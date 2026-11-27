import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import {
  EXTRACTION_JOB_NAME,
  EXTRACTION_JOB_OPTIONS,
  EXTRACTION_QUEUE_NAME,
  extractionJobId,
  type ExtractionJobData,
} from '@parse/contracts';
import type { PrismaClient } from '@parse/db';

export interface ExtractionQueue {
  /** Rejects if the job could not be pushed (Redis down, timeout). */
  enqueue(versionId: string, attempt: number): Promise<void>;
  close(): Promise<void>;
}

export interface BullQueueOptions {
  redisUrl: string;
  /** Upper bound on how long a request waits for Redis before giving up on the push. */
  timeoutMs?: number;
  logger: Logger;
}

export function createBullQueue({ redisUrl, timeoutMs = 2000, logger }: BullQueueOptions): ExtractionQueue & {
  queue: Queue<ExtractionJobData>;
} {
  // One quick retry per command: the API must answer fast; the reconciler covers missed pushes.
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
  let reportedDown = false;
  const onError = (err: Error) => {
    if (reportedDown) return;
    reportedDown = true;
    logger.warn({ err: err.message }, 'redis unavailable; uploads stay queued in Postgres');
  };
  connection.on('error', onError);
  connection.on('ready', () => {
    if (reportedDown) logger.info('redis connection restored');
    reportedDown = false;
  });
  const queue = new Queue<ExtractionJobData>(EXTRACTION_QUEUE_NAME, { connection });
  queue.on('error', onError);

  return {
    queue,
    async enqueue(versionId, attempt) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`enqueue timed out after ${timeoutMs}ms`)), timeoutMs);
      });
      try {
        await Promise.race([
          queue.add(
            EXTRACTION_JOB_NAME,
            { versionId },
            { ...EXTRACTION_JOB_OPTIONS, jobId: extractionJobId(versionId, attempt) },
          ),
          timeout,
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    async close() {
      await queue.close();
      connection.disconnect();
    },
  };
}

/**
 * Best-effort push after the Postgres commit. Never throws: a version left `queued` without a job is
 * re-enqueued by the worker's reconciler, so failing the HTTP request here would only lose the upload.
 */
export async function enqueueExtraction(
  deps: { prisma: PrismaClient; queue: ExtractionQueue; logger: Logger },
  version: { id: string; attempts: number },
): Promise<void> {
  const attempt = version.attempts + 1;
  try {
    await deps.queue.enqueue(version.id, attempt);
  } catch (err) {
    deps.logger.warn({ err, versionId: version.id, attempt }, 'enqueue failed; reconciler will retry');
    return;
  }
  try {
    await deps.prisma.documentVersion.update({ where: { id: version.id }, data: { enqueuedAt: new Date() } });
  } catch (err) {
    deps.logger.warn({ err, versionId: version.id }, 'failed to record enqueuedAt');
  }
}
