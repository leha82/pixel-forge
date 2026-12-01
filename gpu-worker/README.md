# gpu-worker/

연구실 GPU 서버(이 레포를 개발하는 Windows PC, RTX 5000 Ada 32GB)에서 도는 Python 워커. 로드맵 3단계에서 만든다.

- 가상환경은 `gpu-worker/.venv`에 만든다(git 무시됨).
- 개발 중에는 터미널에서 직접 실행하고, 3단계 완료 후 Windows 작업 스케줄러에 부팅 시 자동 실행으로 등록한다.

- Firestore `jobs`를 구독해 `queued` 작업을 가져가고, 결과 PNG를 Firestore 이미지 문서(`users/{uid}/images/{imageId}`)로 올린 뒤 `done`/`error`로 바꾼다. Storage는 쓰지 않는다(무료 요금제).
- 서비스 계정 키는 이 폴더의 `secrets/`(git 무시됨) 또는 서버 환경 변수로만 둔다. 레포에 커밋하지 않는다.
