import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPrismaClient } from '@parse/db';

const TEST_DB = 'parse_test_api';
const ADMIN_URL = 'postgresql://parse:parse@localhost:55432/parse';
const TEST_URL = `postgresql://parse:parse@localhost:55432/${TEST_DB}`;
const dbPackageDir = fileURLToPath(new URL('../../../../packages/db', import.meta.url));

/** Recreates the API's private test database from migrations so each run starts from a known schema. */
export default async function setup() {
  const admin = createPrismaClient(ADMIN_URL);
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE ${TEST_DB}`);
  } finally {
    await admin.$disconnect();
  }
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: dbPackageDir,
    env: { ...process.env, DATABASE_URL: TEST_URL },
    stdio: 'pipe',
  });
}
