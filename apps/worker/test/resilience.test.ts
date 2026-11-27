/**
 * Process-level scenarios: a real worker process (`src/main.ts`) with the real extraction package and its
 * deterministic mock LLM, killed and restarted against the compose Postgres/Redis/MinIO.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { S3Client } from '@aws-sdk/client-s3';
import { FIELDS, type ExtractionJobData } from '@parse/contracts';
import type { PrismaClient } from '@parse/db';
import type { Queue } from 'bullmq';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEnqueue, createExtractionQueue, redisConnection, type Enqueue } from '../src/queue.js';
import { TEST_ENV } from './support/env.js';
import { flushRedis, seedVersion, testPrisma, testS3, truncateAll, uploadFixture, waitFor } from './support/fixtures.js';

const workerDir = fileURLToPath(new URL('..', import.meta.url));
const INVOICE_FIELDS = FIELDS.invoice.length;

let prisma: PrismaClient;
let s3: S3Client;
let queue: Queue<ExtractionJobData>;
let enqueue: Enqueue;
let invoiceKey: string;
const children: WorkerProcess[] = [];

interface WorkerProcess {
  child: ChildProcess;
  output: string[];
  exited: Promise<number | null>;
}

function startWorker(): WorkerProcess {
  // `node --import tsx` keeps it a single process, so signals reach the worker itself (not a wrapper).
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: workerDir,
    env: {
      ...process.env,
      ...TEST_ENV,
      NODE_ENV: 'test',
      LLM_PROVIDER: 'mock',
      LLM_MODEL: 'mock-model',
      LLM_MOCK_DELAY_MS: '3000',
      LLM_MOCK_FAIL: '',
      LEASE_MS: '2000',
      HEARTBEAT_MS: '500',
      RECONCILE_INTERVAL_MS: '1000',
      WORKER_CONCURRENCY: '2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output: string[] = [];
  child.stdout?.on('data', (d: Buffer) => output.push(d.toString()));
  child.stderr?.on('data', (d: Buffer) => output.push(d.toString()));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  const proc = { child, output, exited };
  children.push(proc);
  return proc;
}

async function stopWorker(proc: WorkerProcess, signal: NodeJS.Signals): Promise<number | null> {
  proc.child.kill(signal);
  return proc.exited;
}

async function version(id: string) {
  return prisma.documentVersion.findUniqueOrThrow({ where: { id }, include: { values: true, runs: { orderBy: { attempt: 'asc' } } } });
}

async function waitForStatus(id: string, statuses: string[], what: string, timeoutMs = 25_000) {
  return waitFor(async () => {
    const v = await version(id);
    return statuses.includes(v.status) ? v : null;
  }, { what, timeoutMs, intervalMs: 200 });
}

/** Until the worker has claimed the version and is inside the (3 s) mock LLM call. */
async function waitUntilExtracting(id: string) {
  return waitFor(async () => {
    const v = await version(id);
    if (v.status === 'failed') throw new Error(`version failed before extraction started: ${v.failureReason}`);
    return v.status === 'extracting' && v.parsedText !== null ? v : null;
  }, { what: 'extraction to start', timeoutMs: 20_000, intervalMs: 100 });
}

function expectOneValueSet(v: Awaited<ReturnType<typeof version>>) {
  expect(v.values).toHaveLength(INVOICE_FIELDS);
  expect(new Set(v.values.map((x) => x.field)).size).toBe(INVOICE_FIELDS);
}

beforeAll(async () => {
  prisma = testPrisma();
  s3 = testS3();
  queue = createExtractionQueue(redisConnection(TEST_ENV.REDIS_URL));
  enqueue = createEnqueue(queue);
  invoiceKey = await uploadFixture(s3, 'invoice-001.pdf');
});

afterAll(async () => {
  await queue.close();
  await prisma.$disconnect();
  s3.destroy();
});

beforeEach(async () => {
  await truncateAll(prisma);
  await flushRedis(queue);
});

afterEach(async (ctx) => {
  for (const proc of children.splice(0)) {
    if (ctx.task.result?.state === 'fail') console.error(proc.output.join('').slice(-4000));
    if (proc.child.exitCode === null && proc.child.signalCode === null) await stopWorker(proc, 'SIGKILL');
  }
});

/** What the API does on upload: version row first, then the Redis signal. */
async function uploadQueued() {
  const { versionId } = await seedVersion(prisma, { storageKey: invoiceKey });
  await enqueue(versionId, 1);
  return versionId;
}

describe('worker process resilience', () => {
  it('SIGKILL mid-extraction, then restart: completes with exactly one value set', async () => {
    const id = await uploadQueued();
    const first = startWorker();
    await waitUntilExtracting(id);

    await stopWorker(first, 'SIGKILL');
    startWorker();
    const done = await waitForStatus(id, ['extracted', 'failed'], 'recovery after SIGKILL', 40_000);

    expect(done.status).toBe('extracted');
    expectOneValueSet(done);
    expect(done.runs.map((r) => [r.attempt, r.outcome])).toEqual([
      [1, 'abandoned'],
      [2, 'succeeded'],
    ]);
  }, 60_000);

  it('FLUSHDB while extracting, worker killed, then restart: Postgres rebuilds the queue and nothing is stuck', async () => {
    const id = await uploadQueued();
    const first = startWorker();
    await waitUntilExtracting(id);
    await flushRedis(queue);
    await stopWorker(first, 'SIGKILL');
    // Created while Redis had no job for it, e.g. the API's enqueue failed.
    const { versionId: orphan } = await seedVersion(prisma, { storageKey: invoiceKey });

    startWorker();
    const [done, orphanDone] = await Promise.all([
      waitForStatus(id, ['extracted', 'failed'], 'flushed version', 40_000),
      waitForStatus(orphan, ['extracted', 'failed'], 'orphan version', 40_000),
    ]);

    for (const v of [done, orphanDone]) {
      expect(v.status).toBe('extracted');
      expectOneValueSet(v);
    }
  }, 60_000);

  it('SIGTERM: hands the version back to queued, exits cleanly, and the next worker finishes it', async () => {
    const id = await uploadQueued();
    const first = startWorker();
    await waitUntilExtracting(id);

    const code = await stopWorker(first, 'SIGTERM');

    expect(code).toBe(0);
    const released = await version(id);
    expect(released).toMatchObject({ status: 'queued', leaseExpiresAt: null, attempts: 1 });
    expect(released.runs).toEqual([expect.objectContaining({ attempt: 1, outcome: 'abandoned', error: 'worker shutdown' })]);
    expect(released.values).toHaveLength(0);

    startWorker();
    const done = await waitForStatus(id, ['extracted', 'failed'], 'completion after graceful restart');

    expect(done.status).toBe('extracted');
    expectOneValueSet(done);
    expect(done.runs.map((r) => [r.attempt, r.outcome])).toEqual([
      [1, 'abandoned'],
      [2, 'succeeded'],
    ]);
  }, 60_000);
});
