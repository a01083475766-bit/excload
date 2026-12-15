import path from 'path';
import { defineConfig } from 'vitest/config';

/**
 * 격리된 로컬 동기화 테스트 DB에서만 실행한다.
 * 기본 `npm test` 에는 포함하지 않는다.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'app/lib/workspace-settings/isolated-db.integration.test.ts',
      'app/lib/order-workspace/isolated-db.integration.test.ts',
    ],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
});
