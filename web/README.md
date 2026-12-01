# web/

편집기(정적 사이트). Vite + TypeScript, UI 프레임워크 없음.

```bash
npm install      # 처음 한 번
npm run dev      # 개발 서버 → http://localhost:5173/pixel-forge/
npm test         # 단위 테스트 (Vitest)
npm run build    # 타입 검사 + 배포용 빌드 (dist/)
```

| 폴더 | 내용 |
| --- | --- |
| `src/core/` | 그림 데이터, 레이어 × 프레임 문서, 실행 취소 기록, 선·채우기·크기 변경, 프로필·팔레트, 시트·zip 내보내기 계산 (DOM 없음, 테스트 대상) |
| `src/tools/` | 펜 · 지우개 · 채우기 · 스포이트 |
| `src/storage/` | 작업 프로필 저장소 (1-c는 IndexedDB, 1-f에서 Firestore) |
| `src/ui/` | 화면 배치, 캔버스 표시, 아이콘 |
