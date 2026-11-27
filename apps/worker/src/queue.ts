import {
  EXTRACTION_JOB_NAME,
  EXTRACTION_JOB_OPTIONS,
  EXTRACTION_QUEUE_NAME,
  extractionJobId,
  type ExtractionJobData,
} from '@parse/contracts';
import { Queue, type ConnectionOptions } from 'bullmq';

/** Push "look at version X" for the given (next) attempt. Idempotent through the deterministic jobId. */
export type Enqueue = (versionId: string, attempt: number) => Promise<void>;

export function redisConnection(url: string): ConnectionOptions {
  // BullMQ requires null here for blocking commands; otherwise ioredis errors break the worker loop.
  return { url, maxRetriesPerRequest: null };
}

export function createExtractionQueue(connection: ConnectionOptions): Queue<ExtractionJobData> {
  return new Queue<ExtractionJobData>(EXTRACTION_QUEUE_NAME, { connection });
}

export function createEnqueue(queue: Queue<ExtractionJobData>): Enqueue {
  return async (versionId, attempt) => {
    await queue.add(EXTRACTION_JOB_NAME, { versionId }, { ...EXTRACTION_JOB_OPTIONS, jobId: extractionJobId(versionId, attempt) });
  };
}
