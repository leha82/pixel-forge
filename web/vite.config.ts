import { defineConfig } from 'vitest/config';

export default defineConfig({
  // GitHub Pages 주소(https://leha82.github.io/pixel-forge/)에 맞춘 경로. 배포는 1-g에서 한다.
  base: '/pixel-forge/',
  build: {
    // Firebase(로그인·Firestore) 묶음은 600KB 남짓이지만 편집기가 뜬 뒤 따로 불러온다(storage/cloud.ts).
    chunkSizeWarningLimit: 800,
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
