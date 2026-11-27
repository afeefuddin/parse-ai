/**
 * Isolated resources for this package's integration tests. The API suite uses parse_test_api / Redis DB 1,
 * so nothing here may point at those.
 */
const PG_HOST = process.env.TEST_PG_HOST ?? 'localhost:55432';

export const ADMIN_DATABASE_URL = `postgresql://parse:parse@${PG_HOST}/parse`;
export const TEST_DATABASE_NAME = 'parse_test_worker';

export const TEST_ENV = {
  DATABASE_URL: `postgresql://parse:parse@${PG_HOST}/${TEST_DATABASE_NAME}`,
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:56379/2',
  S3_ENDPOINT: process.env.TEST_S3_ENDPOINT ?? 'http://localhost:59000',
  S3_REGION: 'us-east-1',
  S3_ACCESS_KEY: 'minioadmin',
  S3_SECRET_KEY: 'minioadmin',
  S3_BUCKET: 'documents',
};

export const TEST_S3_PREFIX = 'test-worker/';
