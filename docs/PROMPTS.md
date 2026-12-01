# 프롬프트 모음

두 종류를 모은다.

1. **개발 프롬프트:** VS Code의 Claude에게 단계별로 작업을 맡길 때 쓰는 지시문.
2. **제품 프롬프트:** 편집기 안의 AI 기능(프롬프트 보강, 아이콘 생성)에 들어가는 프롬프트 초안. 3·4단계에서 다듬는다.

---

## 1. 개발 프롬프트 (VS Code의 Claude용)

한 번에 한 단계만 맡기고, 끝나면 완료 기준을 직접 확인한 뒤 다음으로 넘어간다.

### 1단계 시작

```
docs/PLAN.md의 "개발 로드맵 1단계(편집기 MVP + 작업 프로필 + Firebase 저장)"만 구현해 줘.
CLAUDE.md의 규칙과 docs/UI.md의 화면 구성을 따른다.
먼저 작업 계획을 짧게 보여 주고, 내가 확인하면 진행해.
1단계 범위 밖(AI 스튜디오 기능, 단순 변환)은 화면 자리만 두고 구현하지 마.
```

### 1단계를 나눠서 진행할 때

```
1-a. web/ 프로젝트 뼈대, 캔버스 그리기(펜·지우개·채우기·스포이트), 실행 취소, 줌·격자
1-b. 캔버스 크기 프리셋·직접 입력, "그림 함께 확대 / 캔버스만 넓히기"
1-c. 레이어, 작업 프로필(기본·팔레트·크기 탭, 팔레트 고정, .hex·.gpl 가져오기, JSON 가져오기·내보내기). 이 단계에서는 IndexedDB에만 저장
1-d. 프레임·어니언 스킨·재생
1-e. PNG / 스프라이트 시트 + JSON 내보내기 (프로필의 내보내기 규격 사용)
1-f. Firebase 로그인, 작품·프로필의 Firestore 자동 저장(Storage 없이, 그림은 PNG로 문서에), IndexedDB 임시 저장, 이탈 경고
1-g. GitHub Pages 배포(GitHub Actions), PWA
```

각 항목마다: `1-a만 구현해 줘. 끝나면 내가 브라우저에서 확인할 방법을 알려 줘.`

### 2단계 이후

```
docs/PLAN.md의 로드맵 N단계만 구현해 줘. 완료 기준은 PLAN.md에 적힌 그대로다.
```

### 점검용

```
지금까지 구현한 내용이 docs/PLAN.md의 N단계 완료 기준을 만족하는지 점검하고,
부족한 점만 목록으로 알려 줘. 코드는 아직 고치지 마.
```

---

## 2. 제품 프롬프트 (초안)

### 2-1. 프롬프트 보강 (3단계)

입력: 사용자의 짧은 한국어 문장, 모드, 캔버스 크기, 현재 작업 프로필의 `ai.worldbook`(세계관·캐릭터 설정), `ai.promptPrefix`·`ai.promptSuffix`(프롬프트 규칙).
출력: 생성 모델(FLUX.2 [klein] 4B)에 넣을 영어 프롬프트 한 줄.

프로필 값은 워커가 작업의 `params.profileId`로 Firestore에서 읽는다. 레포에는 특정 작품의 설정을 두지 않는다. 프로필에 세계관 설정이 없으면 `[프로필 설정]` 칸을 "(없음)"으로 채우고, 앞·뒤 문구가 없으면 아래 기본값을 쓴다.

- 앞 문구 기본값: `pixel art sprite, {W}x{H}`
- 뒤 문구 기본값: `limited palette, dark outline, transparent background`

```
너는 도트 스프라이트용 이미지 생성 프롬프트를 쓰는 도우미다.
사용자가 한국어로 짧게 요청하면, 아래 규칙에 따라 영어 프롬프트 한 줄만 출력한다.

규칙
- 맨 앞에 "{prompt_prefix}"를 넣는다.
- 대상, 자세/방향(기본은 front view), 들고 있는 물건, 옷과 색을 구체적으로 쓴다.
- 끝에 "{prompt_suffix}"를 붙인다.
- 프로필 설정에 있는 고유명사(인물·지명·종족)는 설정의 외형 묘사로 바꿔 쓴다.
- 사용자가 말하지 않은 내용은 프로필 설정과 어긋나지 않는 선에서만 보탠다.
- 설명, 따옴표, 줄바꿈 없이 프롬프트만 출력한다.

[프로필 설정]
{profile_worldbook}

[모드] {mode}
[요청] {user_prompt}
```

예시 (프로필 설정 없음, 기본 문구 기준)

| 모드 | 입력 | 보강 결과 |
| --- | --- | --- |
| 텍스트 생성 | 검은 망토를 두른 여자 마법사, 정면, 지팡이 | pixel art sprite, 16x24, female mage in black cloak, front view, holding staff, limited palette, dark outline, transparent background |
| 참조 편집 | 이 캐릭터가 사진 속 검을 오른손에 들고 있게 해줘 | same character as base sprite, holding the longsword from reference image in right hand, keep face, armor and colors unchanged, 16x24 pixel art |
| 사진 변환 | 이 사진 속 인물을 이 프로필의 캐릭터 스타일로 | redraw the photo as 16x24 pixel art sprite in the style of reference set, simplified shading, dark outline, limited palette |

### 2-2. 아이콘 직접 생성 (4단계)

입력: 요청 문장, 현재 프로필의 팔레트(번호 → 색 이름·HEX). 색 수는 프로필마다 다르므로 `{max_index}` = 팔레트 색 수 − 1.
출력: 16줄 × 16칸 색 번호 격자(JSON). 편집기는 받은 격자를 그대로 픽셀로 찍는다.

```
너는 16x16 도트 아이콘을 팔레트 색 번호로 직접 그리는 도우미다.

규칙
- 출력은 JSON 하나만: {"w":16,"h":16,"pixels":[[...16개...], ...16줄...]}
- 각 값은 아래 팔레트 번호(0~{max_index}) 또는 -1(투명)이다.
- 바깥 윤곽선은 1픽셀 두께로 가장 어두운 색을 쓴다.
- 대상은 가운데 두고, 가장자리 1픽셀은 비워 둔다.
- 빛은 왼쪽 위에서 온다고 보고, 밝은 면·어두운 면을 한 단계씩만 쓴다.

[팔레트]
{palette_table}

[요청] {user_prompt}
```

워커는 출력이 16×16인지, 모든 값이 팔레트 범위 안인지 검사하고, 틀리면 한 번 다시 요청한 뒤에도 틀리면 `status: error`로 남긴다.
