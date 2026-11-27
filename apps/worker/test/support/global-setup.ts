import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPrismaClient } from '@parse/db';
import { ADMIN_DATABASE_URL, TEST_DATABASE_NAME, TEST_ENV } from './env.js';

const dbPackageDir = fileURLToPath(new URL('../../../../packages/db', import.meta.url));

export default async function setup(): Promise<void> {
  const admin = createPrismaClient(ADMIN_DATABASE_URL);
  try {
    const existing = await admin.$queryRaw<unknown[]>`SELECT 1 FROM pg_database WHERE datname = ${TEST_DATABASE_NAME}`;
    // Identifiers cannot be bound as parameters; the name is a constant above.
    if (existing.length === 0) await admin.$executeRawUnsafe(`CREATE DATABASE "${TEST_DATABASE_NAME}"`);
  } finally {
    await admin.$disconnect();
  }

  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: dbPackageDir,
    env: { ...process.env, DATABASE_URL: TEST_ENV.DATABASE_URL },
    stdio: 'pipe',
  });
}
