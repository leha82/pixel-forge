import { defineConfig } from 'vitest/config';

export default defineConfig({
  // GitHub Pages 주소(https://leha82.github.io/pixel-forge/)에 맞춘 경로. 배포는 1-g에서 한다.
  base: '/pixel-forge/',
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
