import { extractionJobId, type ExtractionJobData } from '@parse/contracts';
import type { PrismaClient } from '@parse/db';
import type { Queue } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEnqueue, createExtractionQueue, redisConnection } from '../../src/queue.js';
import { reconcile, type ReconcilerDeps } from '../../src/reconciler.js';
import { FAST_TIMING, flushRedis, seedVersion, silentLogger, testPrisma, truncateAll } from '../support/fixtures.js';
import { TEST_ENV } from '../support/env.js';

let prisma: PrismaClient;
let queue: Queue<ExtractionJobData>;
let deps: ReconcilerDeps;

const past = () => new Date(Date.now() - 60_000);
const future = () => new Date(Date.now() + 60_000);

beforeAll(async () => {
  prisma = testPrisma();
  queue = createExtractionQueue(redisConnection(TEST_ENV.REDIS_URL));
  deps = { prisma, enqueue: createEnqueue(queue), timing: FAST_TIMING, logger: silentLogger };
});

afterAll(async () => {
  await queue.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  await truncateAll(prisma);
  await flushRedis(queue);
});

async function jobIds(): Promise<string[]> {
  const jobs = await queue.getJobs(['waiting', 'active', 'delayed', 'prioritized']);
  return jobs.map((j) => j.id ?? '').sort();
}

describe('schema guards', () => {
  it('rejects an extracting version without a lease, which the reconciler could never see', async () => {
    await expect(seedVersion(prisma, { status: 'extracting', attempts: 1, leaseExpiresAt: null })).rejects.toThrow(
      /document_versions_lease_check/,
    );
  });
});

describe('reconcile: expired leases', () => {
  it('returns an extracting version with an expired lease to queued, abandons its run and enqueues the next attempt', async () => {
    const { versionId } = await seedVersion(prisma, { status: 'extracting', attempts: 1, leaseExpiresAt: past() });
    await prisma.extractionRun.create({ data: { versionId, attempt: 1, workerId: 'dead-worker' } });

    const summary = await reconcile(deps);

    expect(summary).toMatchObject({ requeued: 1, failed: 0, enqueued: 1 });
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: 'queued', leaseExpiresAt: null, attempts: 1 });
    expect(version.enqueuedAt).toBeInstanceOf(Date);
    expect(await prisma.extractionRun.findFirst({ where: { versionId } })).toMatchObject({ outcome: 'abandoned', error: 'lease expired' });
    expect(await jobIds()).toEqual([extractionJobId(versionId, 2)]);
  });

  it('leaves a version whose lease is still live alone', async () => {
    const { versionId } = await seedVersion(prisma, { status: 'extracting', attempts: 1, leaseExpiresAt: future() });

    const summary = await reconcile(deps);

    expect(summary).toMatchObject({ requeued: 0, failed: 0, enqueued: 0 });
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).toMatchObject({ status: 'extracting' });
    expect(await jobIds()).toEqual([]);
  });

  it('fails a version that was interrupted with no attempts left', async () => {
    const { versionId } = await seedVersion(prisma, { status: 'extracting', attempts: 3, leaseExpiresAt: past() });
    await prisma.extractionRun.create({ data: { versionId, attempt: 3, workerId: 'dead-worker' } });

    const summary = await reconcile(deps);

    expect(summary).toMatchObject({ requeued: 0, failed: 1, enqueued: 0 });
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).toMatchObject({
      status: 'failed',
      failureReason: 'Extraction was interrupted 3 times',
      leaseExpiresAt: null,
    });
    expect(await prisma.extractionRun.findFirst({ where: { versionId } })).toMatchObject({ outcome: 'abandoned', error: 'lease expired' });
    expect(await jobIds()).toEqual([]);
  });

  it('counts the interruption budget from the last retry', async () => {
    const { versionId } = await seedVersion(prisma, { status: 'extracting', attempts: 4, attemptsAtLastRetry: 3, leaseExpiresAt: past() });

    await reconcile(deps);

    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).toMatchObject({ status: 'queued' });
    expect(await jobIds()).toEqual([extractionJobId(versionId, 5)]);
  });
});

describe('reconcile: rebuilding Redis from Postgres', () => {
  it('enqueues a queued version whose job vanished (FLUSHDB) and records enqueuedAt', async () => {
    const { versionId } = await seedVersion(prisma, { status: 'queued', attempts: 0 });
    await deps.enqueue(versionId, 1);
    await flushRedis(queue);
    expect(await jobIds()).toEqual([]);

    await reconcile(deps);

    expect(await jobIds()).toEqual([extractionJobId(versionId, 1)]);
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).enqueuedAt).toBeInstanceOf(Date);
  });

  it('is idempotent: repeated and concurrent runs leave exactly one job per queued version', async () => {
    const { versionId } = await seedVersion(prisma, { status: 'queued', attempts: 1 });

    await reconcile(deps);
    await Promise.all([reconcile(deps), reconcile(deps)]);

    expect(await jobIds()).toEqual([extractionJobId(versionId, 2)]);
  });

  it('never enqueues superseded, failed or extracted versions', async () => {
    for (const status of ['superseded', 'failed', 'extracted'] as const) {
      await seedVersion(prisma, { status, attempts: 1 });
    }

    const summary = await reconcile(deps);

    expect(summary).toMatchObject({ requeued: 0, failed: 0, enqueued: 0 });
    expect(await jobIds()).toEqual([]);
  });

  it('keeps reconciling Postgres state when Redis is unreachable', async () => {
    const { versionId } = await seedVersion(prisma, { status: 'extracting', attempts: 1, leaseExpiresAt: past() });
    const broken: ReconcilerDeps = {
      ...deps,
      enqueue: async () => {
        throw new Error('ECONNREFUSED');
      },
    };

    const summary = await reconcile(broken);

    expect(summary).toMatchObject({ requeued: 1, enqueued: 0, enqueueErrors: 1 });
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).toMatchObject({ status: 'queued', enqueuedAt: null });
  });
});
