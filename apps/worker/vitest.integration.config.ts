import { defineConfig } from 'vitest/config';
import { TEST_ENV } from './test/support/env.js';

export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts', 'test/resilience.test.ts'],
    globalSetup: ['test/support/global-setup.ts'],
    env: TEST_ENV,
    // Suites share one database and one Redis DB and the reconciler scans globally: run them one at a time.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
