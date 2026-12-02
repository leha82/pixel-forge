# web/

편집기(정적 사이트). Vite + TypeScript, UI 프레임워크 없음.

```bash
npm install      # 처음 한 번
npm run dev      # 개발 서버 → http://localhost:5173/pixel-forge/
npm test         # 단위 테스트 (Vitest)
npm run build    # 타입 검사 + 배포용 빌드 (dist/)
npm run preview  # 배포용 빌드를 로컬에서 열기 → http://localhost:4173/pixel-forge/
```

배포: main에 `web/` 변경이 push되면 GitHub Actions(`.github/workflows/deploy.yml`)가 테스트·빌드 후 GitHub Pages에 올린다. 처음 한 번은 레포 Settings → Pages → Source를 **GitHub Actions**로 바꿔야 한다.

저장: 로그인하지 않으면 이 브라우저(IndexedDB)에만, Google로 로그인하면 Firebase(Firestore)에 자동 저장한다. Firebase 설정값은 `src/firebaseConfig.ts`, 보안 규칙은 레포 루트 `firestore.rules`(Firebase 콘솔 → Firestore Database → 규칙 탭에 붙여 넣고 게시). 개발 서버(`localhost`)에서도 로그인된다.

PWA: 배포본에서는 서비스 워커(`public/sw.js`)가 등록되어, 한 번 연 뒤에는 오프라인에서도 열리고 "앱 설치"로 독립 창에서 쓸 수 있다. 개발 서버(`npm run dev`)에서는 등록하지 않는다.

| 폴더 | 내용 |
| --- | --- |
| `src/core/` | 그림 데이터, 레이어 × 프레임 문서, 실행 취소 기록, 선·채우기·크기 변경, 프로필·팔레트, 시트·zip 내보내기, PNG 인코더·디코더, 작품 저장 형식, 이미지 → 도트 단순 변환(`convert.ts`) (DOM 없음, 테스트 대상) |
| `src/tools/` | 펜 · 지우개 · 채우기 · 스포이트 |
| `src/storage/` | 저장: 브라우저 IndexedDB(`db.ts` `localProjects.ts` `indexedDbBackend.ts`), Firebase 로그인·Firestore(`cloud.ts`, 따로 불러옴), 자동 저장(`autosave.ts` `session.ts`), 로그인 전후 작업 공간(`workspace.ts`) |
| `src/ui/` | 화면 배치, 캔버스 표시, 아이콘 |
