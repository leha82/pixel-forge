# 도트 편집기 기획 — 로컬 GPU 서버 기반

> 원본: Claude 문서 「도트 편집기 기획 — 로컬 GPU 서버 기반」(https://claude.ai/artifact/AoXR589nVFiWNv9BX4pLqg), 2026-12-01 기준 내보내기.
> 2026-12-01 변경: 특정 게임 전용 도구에서 **범용 도트 편집기**로 바꾸고, 게임별 설정은 "작업 프로필"로 분리했다.
> 기획이 바뀌면 이 파일을 기준으로 고친다.

## 개요

손으로 찍는 도트 편집과 AI 도트 생성·변환을 한 화면에서 하는 범용 웹 도트 편집기를 만든다. 특정 게임에 묶이지 않고, 사용자가 만든 **작업 프로필**(팔레트, 크기 프리셋, 내보내기 규격, 세계관 설정, 스타일 레퍼런스)에 맞춰 바로 쓸 수 있는 에셋을 만든다.

- 웹 화면은 GitHub Pages, 그림·사진·프로필 저장은 Firebase, AI 생성·변환은 연구실 로컬 GPU 서버가 맡는다.
- 게임별 내용(팔레트 값, 세계관, 캐릭터 설정, 레퍼런스 그림)은 코드와 레포에 넣지 않고, 사용자가 편집기에서 프로필로 만들어 저장한다.
- 이 도구만의 가치는 일반 도트 툴에 없는 기능이다. 프로필 단위의 팔레트 고정, 규격 맞춤 출력, 프로필 설정을 반영한 AI 초안과 손 보정의 반복이 여기에 해당한다.

## 결정 사항

서비스는 GitHub Pages, 저장은 Firebase, AI는 연구실 GPU 서버로 나누고, 웹과 GPU 서버는 Firestore 작업 큐로 연결한다. 게임·작품별 설정은 작업 프로필로 저장한다.

| 항목 | 결정 | 이유 |
| --- | --- | --- |
| 성격 | 범용 도트 편집기 | 특정 게임에 묶지 않고 여러 작품에 쓴다 |
| 저장소 | 게임과 별도 공개 GitHub 레포 | 독립 프로그램이다. 게임과는 출력 포맷(PNG 스프라이트 시트 + JSON)만 공유한다 |
| 작품별 설정 | 작업 프로필 (Firestore 저장, JSON 파일로 가져오기·내보내기) | 게임별 팔레트·세계관을 코드에서 분리하고, 공개 레포에 비공개 설정이 올라가지 않게 한다 |
| 웹 서비스 | GitHub Pages (정적 호스팅, PWA) | 무료이고 설치가 필요 없다. PWA로 설치하면 뒤로가기 버튼이 없는 독립 창으로 뜬다 |
| 그림·사진 저장 | Firebase Auth + Firestore, **무료(Spark) 요금제, Storage 없이** | 클라우드 자동 저장, 다른 PC에서 이어서 작업 가능. 도트 그림은 작아서 Firestore 문서에 PNG로 담는다. 카드를 등록하지 않아 요금이 나가지 않는다 |
| AI 생성·변환 | 연구실 로컬 GPU 서버 (Python 워커) | 사용료가 없고 큰 모델도 돌릴 수 있다 |
| 웹 ↔ GPU 서버 연결 | Firestore 작업 큐 (권장) | 서버가 밖으로 나가는 연결만 쓰므로 학교 방화벽에 포트를 열 필요가 없다 |
| 생성 모델 | FLUX.2 [klein] 4B + 도트 LoRA | Apache 2.0이라 상업 이용이 가능하고, 참조 이미지를 넣는 편집을 지원한다 |
| 단순 변환 | 브라우저 안에서 실행 | 서버 왕복 없이 바로 결과를 볼 수 있다 |

## 작업 프로필

작품(게임)마다 달라지는 설정을 묶은 단위다. 사용자는 프로필을 여러 개 만들 수 있고, 작품마다 프로필 하나를 고른다. 같은 프로필을 쓰는 작품들은 같은 팔레트와 규격을 공유한다.

| 항목 | 내용 | 쓰는 곳 | 단계 |
| --- | --- | --- | --- |
| 이름·설명 | 예: "내 게임", "개인 연습" | 프로필 목록 | 1 |
| 팔레트 | 색 목록(HEX, 색 이름), 팔레트 고정 켜기/끄기. `.hex`·`.gpl` 파일 가져오기 | 칠하기, 이미지 가져오기, AI 결과 정리 | 1 |
| 캔버스 크기 프리셋 | 자주 쓰는 크기 목록(예: 16×24, 32×48, 32×32 타일) | 캔버스 크기 바 | 1 |
| 내보내기 규격 | 시트 배치(열 수, 간격), JSON 형식, 프레임 이름 규칙 | 내보내기 | 1 (초안) · 5 (확정) |
| 세계관·캐릭터 설정 | 자유 텍스트. 고유명사와 외형 묘사 | 프롬프트 보강 | 3 |
| 프롬프트 규칙 | 보강 프롬프트 앞뒤에 붙일 문구(예: "limited palette, dark outline, transparent background") | 프롬프트 보강 | 3 |
| 스타일 레퍼런스 세트 | 프로필의 대표 그림 최대 3장 | 텍스트 생성, 사진 변환 | 4 |
| 전용 LoRA | 이 프로필로 보정한 그림으로 학습한 LoRA | 생성 | 5 |

- **저장:** Firestore `users/{uid}/profiles/{profileId}`, 레퍼런스 그림은 줄여서 Firestore 이미지 문서 `users/{uid}/images/{imageId}`로. 규격은 `shared/profile.schema.json`(초안).
- **가져오기·내보내기:** 프로필을 JSON 파일 하나로 내보내고 가져온다(레퍼런스 그림은 5단계 전까지 제외). 백업이나 다른 계정과의 공유에 쓴다.
- **기본 프로필:** 처음 로그인하면 "기본" 프로필을 만든다. 팔레트 고정은 꺼져 있고, 일반적인 크기 프리셋만 들어 있다.
- **레포와의 관계:** 프로필 내용은 레포에 커밋하지 않는다. 레포에는 프로필 규격(스키마)과 기본 프로필 값만 둔다.

## 시스템 구조

웹과 GPU 서버는 서로 직접 통신하지 않고, Firebase를 사이에 둔 작업 큐로만 주고받는다.

```
[웹 편집기 · GitHub Pages] ──(업로드·작업 생성·구독)──▶ [Firebase: Auth / Firestore jobs·profiles·images]
                                                              ▲
[연구실 GPU 서버 · Python 워커] ──(구독·결과 업로드, 나가는 연결만)──┘
```

작업 하나는 이렇게 흘러간다.

1. 사용자가 사진·레퍼런스를 브라우저에서 줄여 Firestore 이미지 문서로 올린다(문서 하나 1MiB 이하).
2. 웹이 Firestore에 작업 문서를 만든다 (status: queued, 사용할 프로필 ID 포함).
3. GPU 워커가 jobs를 구독하다가 작업을 가져가 running으로 바꾼다.
4. 워커가 작업의 프로필(팔레트, 세계관 설정, 프롬프트 규칙, 레퍼런스)과 입력 이미지 문서를 읽어 모델을 돌리고, 결과 PNG를 Firestore 이미지 문서로 올린다.
5. 워커가 상태를 done으로 바꾸면, 웹이 구독으로 이를 알아채고 결과를 새 레이어로 띄운다.

## 기능 범위

편집과 단순 변환은 브라우저에서, AI가 필요한 기능만 GPU 서버에서 처리한다.

| 기능 | 내용 | 실행 위치 | 단계 |
| --- | --- | --- | --- |
| 기본 편집 | 펜·지우개·채우기·스포이트, 레이어, 줌·그리드, 실행 취소. 캔버스 크기는 8~256픽셀에서 프로필의 프리셋이나 직접 입력으로 정하고, 바꿀 때 '그림 함께 확대'와 '캔버스만 넓히기' 중에서 고른다 | 브라우저 | 1 |
| 작업 프로필 | 프로필 만들기·고르기·편집, JSON 가져오기·내보내기 | 브라우저 + Firebase | 1 |
| 팔레트 | 프로필의 팔레트 사용. 팔레트 고정을 켜면 팔레트 밖의 색 사용 금지 | 브라우저 | 1 |
| 애니메이션 | 프레임 목록, 어니언 스킨, 재생 미리보기 | 브라우저 | 1 |
| 저장·불러오기 | Firestore 자동 저장(그림은 레이어 × 프레임마다 PNG로 문서에 담음), IndexedDB 임시 저장(오프라인·탭 닫힘·한도 초과 대비), 페이지 이탈 경고 | 브라우저 + Firebase | 1 |
| 내보내기 | PNG, 스프라이트 시트 + JSON(프로필의 내보내기 규격) 다운로드 | 브라우저 | 1 |
| 단순 변환 | 이미지 축소, 색 수 줄이기, 프로필 팔레트로 매핑 (pyxelate 방식을 JS로 이식) | 브라우저 | 2 |
| 텍스트 생성 | 텍스트 프롬프트 → 스프라이트 초안 4장 (스타일 레퍼런스는 선택) | GPU 서버 | 3 |
| 프롬프트 보강 | 짧은 한국어 입력 → 생성 모델용 상세 프롬프트. 프로필의 세계관 설정과 프롬프트 규칙을 반영하고, 보강 결과를 입력창 아래에 보여 준다 | GPU 서버(언어 모델) 또는 API | 3 |
| AI 결과 정리 | 생성 결과를 진짜 픽셀 해상도·색으로 복원(proper-pixel-art)한 뒤 프로필 팔레트로 고정 | GPU 서버 | 3 |
| 참조 편집 | 기존 스프라이트 + 첨부 이미지 + 텍스트 + 편집 영역 → 칠한 영역만 합성 (예: 사진 속 검을 든 기존 캐릭터) | GPU 서버 | 4 |
| 사진 변환 | 사진 + 스타일 레퍼런스 → 도트로 재해석 | GPU 서버 | 4 |
| 아이콘 직접 생성 | 언어 모델이 16×16 팔레트 색 번호 격자를 직접 출력, 결과가 바로 편집 가능한 픽셀 | GPU 서버(언어 모델) | 4 |
| 프로필 LoRA | 프로필로 직접 보정한 스프라이트로 그 작품의 스타일 학습 | GPU 서버 | 5 |

AI 결과는 항상 새 레이어로 들어오고, 사람이 손으로 보정한 뒤 확정한다. 애니메이션은 AI가 정면 1프레임 초안을 만들고 나머지 프레임은 편집기 도구로 만든다.

## AI 입력 UI

편집기 오른쪽의 AI 스튜디오 패널 하나에서 텍스트, 이미지 첨부, 편집 영역을 함께 넣어 생성한다. 화면 구성은 [UI.md](UI.md) 참고.

- **모드 전환:** 텍스트 생성 · 참조 편집 · 사진 변환 · 아이콘 네 가지. 모드에 따라 첨부 칸과 편집 영역 칸이 나타나거나 사라진다.
- **프롬프트:** 한국어로 짧게 입력하면 보강된 프롬프트(실제로 모델에 들어가는 문장)를 바로 아래에 보여 준다.
- **첨부 이미지:** 기준(현재 레이어) · 참조 · 스타일 칩으로 구분하고, 끌어다 놓기와 붙여넣기를 지원한다. 모델 한도에 맞춰 최대 4장까지 받는다. 스타일 칩의 기본값은 프로필의 레퍼런스 세트다.
- **편집 영역:** 왼쪽 도구의 'AI 영역' 브러시로 캔버스에 칠한다. 칠한 영역만 결과로 바뀌고 나머지는 원본 그대로 남는다.
- **옵션:** 크기, 팔레트, 후보 수, 실행 엔진을 카드로 보여 준다. 팔레트는 현재 프로필의 팔레트다.
- **결과:** 후보 4장 중 하나를 고르면 새 레이어로 적용되고, 손으로 다듬은 뒤 '확정'하면 원래 레이어에 합쳐진다.
- **상단 바:** 현재 프로필, Firebase 저장 상태, 연구실 GPU의 온라인 여부·대기 건수를 항상 표시한다.

## AI 모델·도구와 라이선스

상업용 결과물에는 상업 이용이 가능한 FLUX.2 [klein] 4B만 쓴다. 비상업 라이선스 모델은 비교 실험용으로만 쓴다.

| 이름 | 용도 | 라이선스 | 비고 |
| --- | --- | --- | --- |
| [FLUX.2 [klein] 4B](https://bfl.ai/blog/flux2-klein-towards-interactive-visual-intelligence) | 생성, 사진 재해석(참조 이미지 최대 4장) | Apache 2.0, 상업 이용 가능 | 약 13GB VRAM (연구실 서버 RTX 5000 Ada 32GB로 충분) |
| FLUX.2 [klein] 9B · [dev] | 품질 비교 실험 | FLUX 비상업 라이선스 | 상업용 결과물에 사용 금지 |
| [pixel-art-lora](https://huggingface.co/limbicnation/pixel-art-lora) | 4B 기반 캐릭터 스프라이트 LoRA | Apache 2.0 (모델 카드) | 투명 배경 게임 에셋에 맞춰져 있음. 문구 `pixel art sprite, …, game asset, transparent background` |
| [proper-pixel-art](https://pypi.org/project/proper-pixel-art/) | AI 결과를 진짜 픽셀 해상도로 복원 | 확인 필요 | Python, 가벼움 (2.x API) |
| [Qwen3-4B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507) | 프롬프트 보강 (한국어 → 영어 프롬프트) | Apache 2.0 | 약 8GB VRAM, 이 PC에서 실행 |
| [pyxelate](https://github.com/sedthh/pyxelate) | 알고리즘 변환 (JS 이식 참고용) | MIT | 브라우저용으로 이식 |
| [Pixelization](https://github.com/WuZongWei6/Pixelization) | 학습 기반 변환 | 비상업 연구용 | 실험용, 상업용 결과물에 사용 금지 |

LoRA는 베이스 모델과 라이선스가 따로 붙는다. 둘 다 상업 이용이 가능해야 상업용 결과물에 쓸 수 있다.

## 연구실 GPU 서버와 Firebase 구성

GPU 서버는 Firestore의 작업 문서를 구독하는 Python 워커 하나로 시작한다. 외부에서 들어오는 연결이 없으므로 학교 방화벽 설정을 바꿀 필요가 없다.

**하드웨어·소프트웨어** (연구실 GPU 서버 = 이 레포를 개발하는 Windows PC, 2026-12-01 확인)

| 항목 | 사양 | 비고 |
| --- | --- | --- |
| OS | Windows 11 Pro for Workstations | |
| GPU | NVIDIA RTX 5000 Ada Generation, VRAM 32GB | FLUX.2 [klein] 4B(약 13GB) 추론과 5단계 LoRA 학습 모두 가능 |
| RAM | 64GB | |
| 저장 공간 | 여유 1TB 이상 | 모델·캐시는 `gpu-worker/models/`, `gpu-worker/cache/`(git 무시) |
| Python | 3.12 | PyTorch(CUDA)는 3단계에서 설치 |

- 스택: Python, PyTorch(CUDA), diffusers, firebase-admin, Pillow, numpy, proper-pixel-art
- 가상환경: `gpu-worker/.venv`(git 무시)에 의존성을 설치한다.
- 상시 실행: Windows 작업 스케줄러에 "로그온 여부와 상관없이 부팅 시 실행"으로 워커를 등록해 재부팅 후 자동 시작한다. 절전·최대 절전 모드는 끈다.
- 개발 PC와 서버가 같으므로, 워커를 개발 중에는 터미널에서 직접 실행하고 상시 실행 등록은 3단계 완료 후에 한다.

**연결 방식 비교**

| 방식 | 장점 | 단점 |
| --- | --- | --- |
| Firestore 작업 큐 (권장) | 포트 개방 불필요, 서버가 꺼져 있어도 작업이 대기열에 남음, 진행 상태를 실시간 표시 | 응답이 HTTP 직접 호출보다 약간 느림 |
| HTTPS API (FastAPI) | 요청과 응답이 단순하고 빠름 | GitHub Pages가 HTTPS라 서버도 HTTPS 필수, 외부 노출(Cloudflare Tunnel 등)과 학교 전산 정책 확인 필요 |

**Firestore 문서**

- `users/{uid}/profiles/{profileId}`: 작업 프로필 (`shared/profile.schema.json`)
- `users/{uid}/projects/{projectId}`: 작품 정보 (이름, 크기, 사용하는 `profileId`, 레이어·프레임 구성)
- `jobs/{jobId}`: AI 작업 큐 (`shared/job.schema.json`)

**작업 문서 초안** (`jobs/{jobId}`)

| 필드 | 값 |
| --- | --- |
| uid | 요청한 사용자 |
| type | generate · edit · photo2pixel · icon · cleanup |
| prompt, promptExpanded | 사용자 입력, 보강된 프롬프트 |
| baseLayerPath | 참조 편집의 기준 스프라이트 이미지 문서 경로 (edit) |
| refPaths | 첨부 이미지와 스타일 레퍼런스 이미지 문서 경로 (기준 포함 최대 4장) |
| maskPath | 편집 영역 마스크 PNG 이미지 문서 경로 (edit) |
| params | 크기, 후보 수, 프로필 ID, seed |
| status | queued → running → done 또는 error |
| resultPaths, error | 후보 PNG 이미지 문서 경로들, 실패 사유 |
| createdAt | 생성 시각 |

**이미지 문서** (Cloud Storage 대신. 무료 요금제는 Storage를 쓸 수 없다)

- `users/{uid}/projects/{projectId}/cels/{layerId}_{frameId}`: 편집 중인 작품의 그림. 레이어 × 프레임마다 PNG 하나(도트라 보통 1KB 안팎), 필드 `layerId` `frameId` `png`(바이트). 칠한 픽셀이 없는 그림은 저장하지 않는다.
- 작품 정보 문서(`users/{uid}/projects/{projectId}`) 필드: `schemaVersion` `name` `profileId` `width` `height` `fps` `layers`(id·name·visible, 아래에서 위) `frames`(id·animation, 재생 순서) `nextLayerId` `nextFrameId` `createdAt` `updatedAt`(밀리초). 지운 레이어·프레임의 ID는 다시 쓰지 않는다.
- `users/{uid}/images/{imageId}`: 사진·레퍼런스·마스크·AI 결과. `kind`(ref · upload · mask · ai), 크기, PNG/JPEG 바이트. 사진·레퍼런스는 브라우저에서 긴 변 768px 이하로 줄여 1MiB 안에 넣는다.
- Firestore 문서 하나는 1MiB까지라, 큰 데이터는 이렇게 나눠 담는다.

**보안**

- Firestore 규칙: 본인 uid의 문서만 읽고 쓸 수 있게 한다. 프로필·이미지 문서도 마찬가지다.
- 워커는 Admin SDK 서비스 계정 키로 접근한다. 키는 서버에만 두고 레포에 커밋하지 않는다.
- 사용자별 하루 작업 수에 상한을 둬서 GPU 독점을 막는다.

**레포 구조**

- `web/`: 편집기 (GitHub Pages 배포)
- `gpu-worker/`: 연구실 서버용 Python 워커
- `shared/`: 작업 문서·작업 프로필·스프라이트 JSON 스키마, 기본 프로필 값

## 개발 로드맵

편집기와 저장을 먼저 완성하고, 서버가 필요 없는 변환을 거쳐 GPU 기능은 3단계부터 붙인다. 프로필은 1단계에서 팔레트·크기·내보내기 항목으로 시작해 단계마다 항목을 늘린다.

1. **편집기 MVP + 작업 프로필 + Firebase 저장**
   - 기본 편집, 작업 프로필(팔레트·크기 프리셋·내보내기 규격 초안), 애니메이션, 로그인, 자동 저장, 시트 내보내기
   - 완료 기준: 프로필을 하나 만들어 그 팔레트로 캐릭터 4프레임을 그려 저장하고, 다른 PC에서 같은 프로필과 작품을 불러와 시트로 내보낼 수 있다.
2. **브라우저 단순 변환**
   - 사진·이미지 축소, 색 감소, 프로필 팔레트 매핑
   - 완료 기준: 사진 한 장이 서버 없이 몇 초 안에 프로필 팔레트로 고정된 도트 레이어로 들어온다.
   - 구현(2026-12): 상단 바 `이미지 가져오기`·끌어다 놓기·붙여넣기 → 변환 창(미리보기) → 새 레이어. 1600×1200 사진이 64×48 레이어로 0.3초 안팎. 자세한 처리 순서는 CLAUDE.md "단순 변환".
3. **GPU 워커 + 텍스트 생성**
   - Firestore 큐, AI 스튜디오 패널(텍스트 생성 모드), 프로필의 세계관 설정·프롬프트 규칙 편집, 프롬프트 보강, FLUX.2 [klein] 4B와 도트 LoRA, proper-pixel-art 정리
   - 완료 기준: 한국어로 짧게 입력하면 프로필 설정을 반영해 보강된 프롬프트로 생성한 후보 4장이 진짜 픽셀 해상도와 프로필 팔레트로 돌아온다.
   - 구현(2026-12): 프롬프트 보강은 이 PC의 Qwen3-4B-Instruct-2507(Apache 2.0, API 비용 없음). 후보는 AI 레이어로 적용하고 레이어 목록의 `확정`으로 합친다. 자세한 결정은 CLAUDE.md "AI 텍스트 생성", 워커 설치·실행은 `gpu-worker/README.md`.
4. **이미지 참조: 참조 편집 · 사진 변환 · 아이콘**
   - 이미지 첨부, AI 영역 브러시와 마스크 합성, 프로필 스타일 레퍼런스 세트, 아이콘 직접 생성
   - 완료 기준: 기존 캐릭터에 사진 속 검을 들려도, 칠한 영역 밖의 픽셀은 한 개도 바뀌지 않는다.
5. **출력 규격 확정과 프로필 LoRA**
   - 내보내기 규격 확정(프로필마다 고를 수 있는 형식), 프로필별 보정본으로 LoRA 학습, 레퍼런스 포함 프로필 내보내기
   - 완료 기준: 프로필의 내보내기 규격으로 만든 출력물을 대상 게임이 수정 없이 읽는다.

## 리스크와 주의사항

시작 전에 꼭 할 일은 상업용 결과물에 쓸 모델의 라이선스를 확인하는 것이다. Firebase는 무료(Spark) 요금제로 쓰고 카드를 등록하지 않는다.

| 리스크 | 내용 | 대응 |
| --- | --- | --- |
| Firebase 요금제 | [Cloud Storage는 Blaze(종량제) 요금제가 필수](https://firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024)라 무료(Spark)에서는 쓸 수 없다. Firestore 무료 한도는 저장 1GiB, 하루 쓰기 2만·읽기 5만 회 안팎이다 | Storage 없이 그림을 Firestore 문서에 PNG로 담는다. 자동 저장은 몇 초 간격으로 바뀐 그림만 쓴다. 한도를 넘으면 그날은 IndexedDB에 남겼다가 다음 날 올린다. 무료 요금제는 한도를 넘어도 청구하지 않고 멈추기만 한다 |
| 문서 크기 | Firestore 문서 하나는 1MiB까지다 | 그림은 레이어 × 프레임 단위 문서로 나누고, 사진·레퍼런스는 브라우저에서 줄여 올린다 |
| 학교 네트워크 | 연구실 서버를 외부에 열려면 전산 정책 확인이 필요하다 | Firestore 큐 방식으로 포트를 열지 않는다 |
| 모델 라이선스 | 9B·[dev]·Pixelization은 비상업 라이선스다 | 상업용 결과물은 4B + 상업 이용 가능한 LoRA로만 만든다 |
| 저작권 | 상용 게임 스프라이트를 레퍼런스나 학습 데이터로 쓰면 문제가 될 수 있다 | 직접 그리거나 보정한 레퍼런스 세트만 쓴다 |
| 사진 개인정보 | 타인 얼굴이 나온 사진이 업로드될 수 있다 | 본인 사진 또는 동의받은 사진만 쓰고, Firestore 규칙으로 본인만 접근하게 한다. 사진 → 도트 변환(2단계)은 브라우저 안에서만 하고 올리지 않는다 |
| 프레임 일관성 | AI로는 애니메이션 프레임 간 일관성을 맞추기 어렵다 | AI는 1프레임 초안만 만들고 나머지는 편집기에서 만든다 |
| 서버 다운 | 연구실 서버가 꺼지면 AI 기능이 멈춘다 | 작업은 큐에 남기고, UI에 "대기 중" 상태를 표시한다 |
| 개발·서버 겸용 | 연구실 서버가 개발 PC이기도 해서 재부팅·Windows 업데이트·다른 GPU 작업과 겹치면 AI 작업이 멈추거나 느려진다 | 자동 시작 등록, Windows 업데이트 재시작 시간을 사용 시간 밖으로 설정, 워커는 한 번에 작업 하나만 처리 |
| 공개 레포 | 레포가 공개(public)라 무료 GitHub Pages를 쓸 수 있는 대신, 커밋한 내용은 누구나 볼 수 있고 기록에서 지워도 사본이 남을 수 있다 | 비밀 키·`.env`는 `.gitignore`로 막는다. 사용자 사진, AI 결과, 작업 프로필(세계관·팔레트·레퍼런스)은 레포가 아니라 Firebase에 둔다. Firebase 웹 설정값은 공개돼도 되지만 보안 규칙은 반드시 건다 |
| 프로필 규격 변경 | 단계가 진행되며 프로필 항목이 늘어나, 예전에 저장한 프로필이나 내보낸 JSON과 맞지 않을 수 있다 | 프로필에 `schemaVersion`을 두고, 불러올 때 빠진 항목은 기본값으로 채운다 |
| 로그인 도메인 | Firebase Auth는 승인된 도메인에서만 로그인된다 | Firebase 콘솔 Auth 설정의 승인된 도메인에 `leha82.github.io`를 추가한다 |

## 참고 자료

- [FLUX.2 [klein] 발표 (Black Forest Labs)](https://bfl.ai/blog/flux2-klein-towards-interactive-visual-intelligence)
- [FLUX.2 GitHub 저장소와 모델별 라이선스](https://github.com/black-forest-labs/flux2)
- [Cloud Storage for Firebase 요금제 변경 FAQ](https://firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024) (Storage를 쓰지 않는 이유)
- [Firestore 사용량 한도](https://firebase.google.com/docs/firestore/quotas) · [Firebase 요금제](https://firebase.google.com/pricing)
- [pixel-art-lora (FLUX.2 klein 4B용)](https://huggingface.co/limbicnation/pixel-art-lora)
- [proper-pixel-art](https://pypi.org/project/proper-pixel-art/)
- [pyxelate](https://github.com/sedthh/pyxelate)
- [Pixelization (SIGGRAPH Asia 2022)](https://github.com/WuZongWei6/Pixelization)
