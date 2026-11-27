import { defineConfig } from 'vitest/config';

// Isolated from the worker's suite: own database (parse_test_api), Redis DB 1, own bucket.
const env = {
  DATABASE_URL: 'postgresql://parse:parse@localhost:55432/parse_test_api',
  REDIS_URL: 'redis://localhost:56379/1',
  S3_ENDPOINT: 'http://localhost:59000',
  S3_REGION: 'us-east-1',
  S3_ACCESS_KEY: 'minioadmin',
  S3_SECRET_KEY: 'minioadmin',
  S3_BUCKET: 'parse-test-api',
};

export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    globalSetup: ['test/integration/global-setup.ts'],
    env,
    // Files share one database and Redis DB; run them one at a time.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
