import type { PrismaClient } from '@parse/db';
import type { Logger } from 'pino';
import type { TimingConfig } from './config.js';
import type { Enqueue } from './queue.js';

export interface ReconcilerDeps {
  prisma: PrismaClient;
  enqueue: Enqueue;
  timing: Pick<TimingConfig, 'maxAttempts'>;
  logger: Logger;
  now?: () => Date;
}

export interface ReconcileSummary {
  /** Expired leases returned to queued. */
  requeued: number;
  /** Expired leases with no attempts left, marked failed. */
  failed: number;
  /** Queued versions pushed to Redis (re-adding a waiting job is a no-op thanks to the jobId). */
  enqueued: number;
  enqueueErrors: number;
}

/**
 * Makes Redis agree with Postgres. Safe to run concurrently from several workers: every state change is a
 * compare-and-set on the row as read, and enqueueing is idempotent per (version, attempt).
 */
export async function reconcile(deps: ReconcilerDeps): Promise<ReconcileSummary> {
  const log = deps.logger.child({ entryPoint: 'reconciler' });
  const summary: ReconcileSummary = { requeued: 0, failed: 0, enqueued: 0, enqueueErrors: 0 };
  await reapExpiredLeases(deps, log, summary);
  await enqueueQueued(deps, log, summary);
  if (summary.requeued || summary.failed || summary.enqueueErrors) {
    log.info({ event: 'reconcile_finished', ...summary }, 'reconciled');
  }
  return summary;
}

async function reapExpiredLeases(deps: ReconcilerDeps, log: Logger, summary: ReconcileSummary): Promise<void> {
  const { prisma, timing } = deps;
  const now = deps.now?.() ?? new Date();
  const expired = await prisma.documentVersion.findMany({
    where: { status: 'extracting', leaseExpiresAt: { lt: now } },
    select: { id: true, attempts: true, attemptsAtLastRetry: true },
  });

  for (const v of expired) {
    const used = v.attempts - v.attemptsAtLastRetry;
    const exhausted = used >= timing.maxAttempts;
    const changed = await prisma.$transaction(async (tx) => {
      const { count } = await tx.documentVersion.updateMany({
        // A heartbeat that renewed the lease since our read, or a new claim, makes this a no-op.
        where: { id: v.id, status: 'extracting', attempts: v.attempts, leaseExpiresAt: { lt: now } },
        data: exhausted
          ? { status: 'failed', failureReason: `Extraction was interrupted ${used} times`, leaseExpiresAt: null }
          : { status: 'queued', leaseExpiresAt: null },
      });
      if (count === 1) {
        await tx.extractionRun.updateMany({
          where: { versionId: v.id, outcome: 'running' },
          data: { outcome: 'abandoned', error: 'lease expired', finishedAt: new Date() },
        });
      }
      return count === 1;
    });
    if (!changed) continue;
    if (exhausted) summary.failed += 1;
    else summary.requeued += 1;
    log.warn(
      { event: exhausted ? 'lease_expired_failed' : 'lease_expired_requeued', versionId: v.id, attempt: v.attempts },
      exhausted ? 'lease expired with no attempts left; marked failed' : 'lease expired; requeued',
    );
  }
}

async function enqueueQueued(deps: ReconcilerDeps, log: Logger, summary: ReconcileSummary): Promise<void> {
  const { prisma } = deps;
  const queued = await prisma.documentVersion.findMany({ where: { status: 'queued' }, select: { id: true, attempts: true } });
  for (const v of queued) {
    try {
      await deps.enqueue(v.id, v.attempts + 1);
    } catch (err) {
      summary.enqueueErrors += 1;
      log.warn({ event: 'enqueue_failed', versionId: v.id, err }, 'could not enqueue queued version');
      continue;
    }
    summary.enqueued += 1;
    await prisma.documentVersion.updateMany({ where: { id: v.id, status: 'queued' }, data: { enqueuedAt: new Date() } });
  }
}
