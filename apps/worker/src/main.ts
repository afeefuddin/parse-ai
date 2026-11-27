import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { EXTRACTION_QUEUE_NAME, type ExtractionJobData } from '@parse/contracts';
import { createPrismaClient } from '@parse/db';
import { compareToBase, extractDocument, llmConfigFromEnv, parsePdf } from '@parse/extraction';
import { Worker } from 'bullmq';
import { pino } from 'pino';
import { loadWorkerConfig } from './config.js';
import { processVersion, type ProcessorDeps } from './processor.js';
import { createEnqueue, createExtractionQueue, redisConnection } from './queue.js';
import { reconcile } from './reconciler.js';
import { createS3Client, createS3Storage } from './storage.js';

/** Past this, exit anyway: anything still claimed is recovered by lease expiry. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

// Same path from src/main.ts (tsx) and dist/main.js. Already-set variables win, so compose/tests can override.
const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (process.env.NODE_ENV !== 'production' && existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const logger = pino({ name: 'worker', level: process.env.LOG_LEVEL ?? 'info' });
const config = loadWorkerConfig();
const workerId = `${hostname()}:${process.pid}`;
const log = logger.child({ workerId });

const prisma = createPrismaClient(config.databaseUrl);
const s3 = createS3Client(config.s3);
const connection = redisConnection(config.redisUrl);
const queue = createExtractionQueue(connection);
const enqueue = createEnqueue(queue);
const shutdown = new AbortController();

const processorDeps: Omit<ProcessorDeps, 'logger'> = {
  prisma,
  storage: createS3Storage(s3, config.s3.bucket),
  extraction: { parsePdf, extractDocument, compareToBase, llmConfigFromEnv: () => llmConfigFromEnv() },
  timing: config.timing,
  workerId,
  enqueue,
  signal: shutdown.signal,
};

const worker = new Worker<ExtractionJobData>(
  EXTRACTION_QUEUE_NAME,
  async (job) => {
    const result = await processVersion(job.data.versionId, {
      ...processorDeps,
      logger: logger.child({ entryPoint: 'queue', jobId: job.id }),
    });
    return result.outcome;
  },
  { connection, concurrency: config.concurrency },
);
worker.on('failed', (job, err) => {
  // Only infrastructure errors reach here (expected failures are recorded as version state).
  log.error({ event: 'job_errored', jobId: job?.id, versionId: job?.data.versionId, err }, 'job threw; lease expiry will recover it');
});
worker.on('error', (err) => log.error({ event: 'worker_error', err }, 'worker error'));

let reconciling: Promise<void> | undefined;
function runReconcile(): Promise<void> {
  reconciling ??= reconcile({ prisma, enqueue, timing: config.timing, logger: log })
    .then(() => undefined)
    .catch((err: unknown) => log.error({ event: 'reconcile_failed', err }, 'reconcile failed'))
    .finally(() => {
      reconciling = undefined;
    });
  return reconciling;
}
const reconcileTimer = setInterval(() => void runReconcile(), config.timing.reconcileIntervalMs);
void runReconcile();

log.info(
  { event: 'worker_started', concurrency: config.concurrency, ...config.timing },
  'worker started',
);

let stopping = false;
async function stop(signal: NodeJS.Signals): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info({ event: 'worker_stopping', signal }, 'shutting down');
  const forceExit = setTimeout(() => {
    log.warn({ event: 'worker_shutdown_timeout' }, 'shutdown timed out; exiting');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  clearInterval(reconcileTimer);
  // Stop fetching first, then abort: in-flight processors hand their versions back to `queued`.
  const closing = worker.close();
  shutdown.abort();
  await closing;
  await reconciling;
  await queue.close();
  await prisma.$disconnect();
  s3.destroy();
  log.info({ event: 'worker_stopped' }, 'worker stopped');
  process.exit(0);
}

process.on('SIGTERM', (s) => void stop(s));
process.on('SIGINT', (s) => void stop(s));
