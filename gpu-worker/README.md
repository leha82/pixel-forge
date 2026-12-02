# gpu-worker/

연구실 GPU 서버(이 레포를 개발하는 Windows PC, RTX 5000 Ada 32GB)에서 도는 Python 워커. 3단계에서 만들었다.

Firestore `jobs`를 지켜보다가 `queued` 작업을 하나씩 가져가 처리한다. 웹과 직접 통신하지 않으므로 방화벽을 열 필요가 없다.

1. **프롬프트 보강**: 짧은 한국어 요청 + 프로필의 세계관 설정·앞뒤 문구 → 영어 프롬프트 한 줄. 이 PC에서 언어 모델(Qwen3-4B-Instruct)로 돌린다. 템플릿은 `docs/PROMPTS.md` 2-1.
2. **생성**: FLUX.2 [klein] 4B + 도트 LoRA(Limbicnation/pixel-art-lora)로 후보 1~4장. 긴 변 512px, 4단계.
3. **정리**: proper-pixel-art로 진짜 픽셀 해상도 복원 → 테두리에 닿은 배경을 투명하게 → 내용만 잘라 출력 크기(캔버스)에 아래쪽·가운데로 맞춤(크면 비율 유지하며 축소) → 프로필 팔레트의 가장 가까운 색(OKLab)으로 고정.
4. **결과**: PNG를 `users/{uid}/images/{imageId}`(kind `ai`) 문서에 담고, 작업에 `resultPaths`·`promptExpanded`를 적은 뒤 `done`(실패하면 `error`와 사유).

그 밖에 `gpu/status`에 2분마다 온라인 신호와 대기 건수를 남기고(웹 상단 바 칩), 사용자별 하루 작업 수를 `usage/{uid}_{날짜}`로 센다(기본 100건).

## 모델 (모두 상업 이용 가능)

| 모델 | 라이선스 | 크기 |
| --- | --- | --- |
| [black-forest-labs/FLUX.2-klein-4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B) | Apache 2.0 | 약 16GB (diffusers 폴더만) |
| [Limbicnation/pixel-art-lora](https://huggingface.co/Limbicnation/pixel-art-lora) | Apache 2.0 | 325MB |
| [Qwen/Qwen3-4B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507) | Apache 2.0 | 약 8GB |

모델은 `gpu-worker/models/`(git 무시)에 받는다. VRAM은 둘 다 올려 두면 약 24GB.

## 설치 (처음 한 번)

```powershell
cd gpu-worker
python -m venv .venv
.venv\Scripts\python -m pip install torch --index-url https://download.pytorch.org/whl/cu130
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m worker download     # 모델 내려받기 (약 25GB)
.venv\Scripts\python -m pytest              # 모델 없이 도는 부분 테스트
```

## 서비스 계정 키 (사용자가 직접)

워커는 Firebase Admin SDK로 Firestore에 접근한다(보안 규칙을 거치지 않으므로 키를 잘 지켜야 한다).

1. Firebase 콘솔 → 톱니바퀴 → **프로젝트 설정** → **서비스 계정** 탭 → **새 비공개 키 생성**.
2. 받은 JSON 파일을 `gpu-worker/secrets/service-account.json`으로 옮긴다(`secrets/`는 git 무시).
3. 이 파일은 **커밋하지 않고, 메일·메신저·AI 대화 등 어디에도 보내지 않는다.** 잃어버리거나 새어 나가면 같은 화면에서 키를 지우고 새로 만든다.

다른 경로에 두려면 환경 변수 `GOOGLE_APPLICATION_CREDENTIALS`로 알려 준다.

## 실행

```powershell
.venv\Scripts\python -m worker                         # 작업 큐 처리 (Ctrl+C로 멈춤)
.venv\Scripts\python -m worker try "검은 망토 마법사" --size 32x48   # Firestore 없이 바로 생성 → outputs/
```

`try`는 키 없이 모델·정리 과정을 점검할 때 쓴다(`--no-expand`, `--seed`, `--count`, `--palette #rrggbb,...`, `--worldbook "..."`).

설정은 환경 변수로 바꾼다(`worker/config.py`): `PIXELFORGE_DAILY_JOB_LIMIT`, `PIXELFORGE_GENERATE_LONG_SIDE`, `PIXELFORGE_PIXEL_LORA_SCALE` 등.

## 상시 실행 (작업 스케줄러)

**관리자 PowerShell**에서 한 번 실행한다(레포 폴더에서):

```powershell
powershell -ExecutionPolicy Bypass -File gpu-worker\scripts\install-task.ps1
```

- 작업 이름 `pixel-forge GPU worker`: 컴퓨터를 켜고 1분 뒤 시작, 로그온하지 않아도 실행(S4U, 암호 저장 없음), 실행 시간 제한 없음.
- 실행기 `scripts\run-worker.ps1`: 워커가 죽으면 30초 뒤 다시 켜고, 이미 워커가 돌고 있으면 바로 끝낸다(모델이 두 번 올라가지 않게). 로그는 `gpu-worker\logs\worker-날짜.log`(14일 보관, git 무시).
- 전원에 꽂혀 있을 때 절전·최대 절전을 끈다(모니터 끄기는 그대로).
- 상태 보기: 작업 스케줄러 → 작업 스케줄러 라이브러리 → `pixel-forge GPU worker`, 또는 웹 상단의 GPU 칩.
- 워커 코드를 바꾼 뒤에는 다시 시작해야 반영된다: `uninstall-task.ps1`로 멈추고 `install-task.ps1`을 다시 실행(또는 PC 재시작).
- 지우기: `powershell -ExecutionPolicy Bypass -File gpu-worker\scripts\uninstall-task.ps1` (관리자)

개발 중에 터미널에서 `python -m worker`를 직접 돌릴 때는 예약 작업을 먼저 멈춘다(같은 GPU에 모델이 두 번 올라가면 VRAM이 모자란다).
