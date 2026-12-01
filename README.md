# pixel-forge

AI를 활용한 범용 도트(픽셀 아트) 편집기. 손으로 찍는 도트 편집과 AI 생성·변환을 한 화면에서 하고, 작품마다 만든 **작업 프로필**(팔레트, 크기 프리셋, 내보내기 규격, 세계관 설정, 스타일 레퍼런스)에 맞춰 결과를 바로 내보낸다.

- 웹 편집기: GitHub Pages (PWA) — https://leha82.github.io/pixel-forge/
- 저장: Firebase 무료 요금제 (Auth · Firestore). 그림도 Firestore에 PNG로 저장한다. 작업 프로필도 Firestore에 저장하고 JSON 파일로 가져오기·내보내기
- AI: 연구실 로컬 GPU 서버의 Python 워커 (Firestore 작업 큐로 연결)

| 폴더 | 내용 |
| --- | --- |
| `web/` | 편집기 |
| `gpu-worker/` | GPU 서버용 Python 워커 |
| `shared/` | 작업 문서·작업 프로필 JSON 스키마 |
| `docs/` | [기획](docs/PLAN.md) · [화면 구성](docs/UI.md) · [프롬프트](docs/PROMPTS.md) |

진행 상황은 [docs/PLAN.md](docs/PLAN.md)의 개발 로드맵을 기준으로 한다.
