import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pino } from 'pino';
import { createPrismaClient } from '@parse/db';
import { createApp } from './app.js';
import { createBullQueue } from './queue.js';
import { createS3Storage } from './storage.js';

// Dev convenience: the monorepo keeps one .env at the root. Real environments set variables directly,
// and process.loadEnvFile never overrides variables that are already set.
const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const logger = pino({ name: 'api', level: process.env.LOG_LEVEL ?? 'info' });

async function main() {
  const port = Number(process.env.API_PORT ?? 4000);
  if (!Number.isInteger(port) || port <= 0) throw new Error(`API_PORT must be a port number, got ${process.env.API_PORT}`);

  const prisma = createPrismaClient(required('DATABASE_URL'));
  const storage = createS3Storage({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION ?? 'us-east-1',
    accessKeyId: process.env.S3_ACCESS_KEY,
    secretAccessKey: process.env.S3_SECRET_KEY,
    bucket: required('S3_BUCKET'),
  });
  // Redis is optional at boot: reads keep working, and uploads stay `queued` until the reconciler pushes them.
  const queue = createBullQueue({ redisUrl: required('REDIS_URL'), logger });

  const corsOrigins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  await storage.ensureBucket();
  const server = createApp({ prisma, storage, queue, logger, corsOrigins }).listen(port, () => logger.info({ port }, 'api listening'));

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    const force = setTimeout(() => {
      logger.error('graceful shutdown timed out');
      process.exit(1);
    }, 10_000);
    force.unref();
    server.close(() => {
      void Promise.allSettled([queue.close(), prisma.$disconnect()]).then(() => {
        logger.info('shutdown complete');
        process.exit(0);
      });
    });
    server.closeIdleConnections();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'api failed to start');
  process.exit(1);
});
