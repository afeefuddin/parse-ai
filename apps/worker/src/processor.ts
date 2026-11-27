import { randomUUID } from 'node:crypto';
import type { DocumentType, NormalizedValue } from '@parse/contracts';
import { Prisma, type PrismaClient } from '@parse/db';
import type { compareToBase, extractDocument, ExtractionOutcome, LlmConfig, parsePdf } from '@parse/extraction';
import type { Logger } from 'pino';
import type { TimingConfig } from './config.js';
import { describeFailure, type Failure, type Stage } from './failure.js';
import type { Enqueue } from './queue.js';
import type { PdfStorage } from './storage.js';

/** Everything the processor calls into @parse/extraction for; injected so tests can use fakes. */
export interface ExtractionDeps {
  parsePdf: typeof parsePdf;
  extractDocument: typeof extractDocument;
  compareToBase: typeof compareToBase;
  llmConfigFromEnv: () => LlmConfig;
}

export interface ProcessorDeps {
  prisma: PrismaClient;
  storage: PdfStorage;
  extraction: ExtractionDeps;
  timing: TimingConfig;
  workerId: string;
  logger: Logger;
  /** Used after a graceful release so another worker can resume without waiting for the reconciler. */
  enqueue?: Enqueue;
  /** Aborted when this worker is shutting down. */
  signal?: AbortSignal;
  now?: () => Date;
}

export type ProcessOutcome = 'skipped' | 'exhausted' | 'extracted' | 'failed' | 'abandoned' | 'released';

export interface ProcessResult {
  outcome: ProcessOutcome;
  /** The attempt this call claimed; null when it claimed nothing. */
  attempt: number | null;
  detail?: string;
  baseVersionId?: string | null;
}

type AbortCause = 'claim lost' | 'worker shutdown';

class Aborted extends Error {
  constructor(readonly abortCause: AbortCause) {
    super(abortCause);
  }
}

class StageError extends Error {
  constructor(
    readonly stage: Stage,
    readonly original: unknown,
  ) {
    super(stage);
  }
}

interface Claim {
  versionId: string;
  attempt: number;
  runId: string;
}

type ClaimResult = { kind: 'claimed'; attempt: number } | { kind: 'skipped'; detail: string } | { kind: 'exhausted'; used: number };

const COMMIT_TIMEOUT_MS = 15_000;

/**
 * Handles one "look at version X" signal. Postgres decides everything: the job payload is only an id,
 * and every write is conditional on this call still owning the claim (status extracting + its attempt number).
 * Expected failures become state (`failed`), never exceptions; only infrastructure errors (e.g. Postgres
 * unreachable) escape, and the lease + reconciler recover from those.
 */
export async function processVersion(versionId: string, deps: ProcessorDeps): Promise<ProcessResult> {
  const startedAt = Date.now();
  const log = deps.logger.child({ versionId, workerId: deps.workerId });
  const result = await processClaimed(versionId, deps, log);
  const level = result.outcome === 'failed' || result.outcome === 'exhausted' ? 'warn' : 'info';
  log[level](
    { event: 'extraction_finished', outcome: result.outcome, attempt: result.attempt, detail: result.detail, durationMs: Date.now() - startedAt },
    `extraction ${result.outcome}`,
  );
  return result;
}

async function processClaimed(versionId: string, deps: ProcessorDeps, log: Logger): Promise<ProcessResult> {
  // Claiming now would only burn an attempt; the version stays queued for the reconciler of the next worker.
  if (deps.signal?.aborted) return { outcome: 'skipped', attempt: null, detail: 'worker shutting down' };
  const claimed = await claim(versionId, deps);
  if (claimed.kind === 'skipped') return { outcome: 'skipped', attempt: null, detail: claimed.detail };
  if (claimed.kind === 'exhausted') return { outcome: 'exhausted', attempt: null, detail: `after ${claimed.used} attempts` };

  const { attempt } = claimed;
  const run = await deps.prisma.extractionRun.create({ data: { versionId, attempt, workerId: deps.workerId }, select: { id: true } });
  const ownership: Claim = { versionId, attempt, runId: run.id };
  log.info({ event: 'extraction_claimed', attempt }, 'claimed version');

  const controller = new AbortController();
  const onShutdown = () => controller.abort(new Aborted('worker shutdown'));
  if (deps.signal?.aborted) onShutdown();
  deps.signal?.addEventListener('abort', onShutdown, { once: true });
  const stopHeartbeat = startHeartbeat(ownership, deps, controller, log);

  try {
    let outcome: { extraction: ExtractionOutcome; documentId: string; number: number };
    try {
      outcome = await extract(ownership, deps, controller.signal);
    } catch (err) {
      stopHeartbeat();
      if (err instanceof Aborted) {
        return err.abortCause === 'worker shutdown' ? release(ownership, deps, log) : abandon(ownership, deps);
      }
      if (err instanceof StageError) return recordFailure(ownership, deps, describeFailure(err.stage, err.original));
      throw err;
    }
    // A result in hand is committed even if shutdown began meanwhile; the commit re-checks ownership anyway.
    stopHeartbeat();
    return await commit(ownership, outcome, deps);
  } finally {
    stopHeartbeat();
    deps.signal?.removeEventListener('abort', onShutdown);
  }
}

async function claim(versionId: string, deps: ProcessorDeps): Promise<ClaimResult> {
  const { prisma, timing } = deps;
  const version = await prisma.documentVersion.findUnique({
    where: { id: versionId },
    select: { status: true, attempts: true, attemptsAtLastRetry: true },
  });
  if (!version) return { kind: 'skipped', detail: 'version not found' };
  if (version.status !== 'queued') return { kind: 'skipped', detail: `status is ${version.status}` };

  // Compare-and-set on the row we just read: a concurrent claim, retry or supersede makes count 0.
  const unchanged = { id: versionId, status: 'queued' as const, attempts: version.attempts, attemptsAtLastRetry: version.attemptsAtLastRetry };
  const used = version.attempts - version.attemptsAtLastRetry;
  if (used >= timing.maxAttempts) {
    const { count } = await prisma.documentVersion.updateMany({
      where: unchanged,
      data: { status: 'failed', failureReason: `Extraction failed after ${used} attempts`, leaseExpiresAt: null },
    });
    return count === 1 ? { kind: 'exhausted', used } : { kind: 'skipped', detail: 'lost claim race' };
  }

  const { count } = await prisma.documentVersion.updateMany({
    where: unchanged,
    data: { status: 'extracting', attempts: version.attempts + 1, leaseExpiresAt: leaseUntil(deps) },
  });
  return count === 1 ? { kind: 'claimed', attempt: version.attempts + 1 } : { kind: 'skipped', detail: 'lost claim race' };
}

function leaseUntil(deps: ProcessorDeps): Date {
  return new Date((deps.now?.() ?? new Date()).getTime() + deps.timing.leaseMs);
}

function owned(c: Claim) {
  return { id: c.versionId, status: 'extracting' as const, attempts: c.attempt };
}

function startHeartbeat(c: Claim, deps: ProcessorDeps, controller: AbortController, log: Logger): () => void {
  let beating = false;
  const timer = setInterval(() => {
    if (beating || controller.signal.aborted) return;
    beating = true;
    deps.prisma.documentVersion
      .updateMany({ where: owned(c), data: { leaseExpiresAt: leaseUntil(deps) } })
      .then(({ count }) => {
        if (count === 0) controller.abort(new Aborted('claim lost'));
      })
      .catch((err: unknown) => {
        // Transient DB trouble: keep trying; if it persists the lease expires and the reconciler takes over.
        log.warn({ event: 'heartbeat_failed', attempt: c.attempt, err }, 'heartbeat failed');
      })
      .finally(() => {
        beating = false;
      });
  }, deps.timing.heartbeatMs);
  return () => clearInterval(timer);
}

/** Resolves with `work`, or rejects with the abort reason as soon as `signal` fires. */
function unlessAborted<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function stage<T>(name: Stage, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  try {
    return await unlessAborted(signal, work());
  } catch (err) {
    if (err instanceof Aborted) throw err;
    throw new StageError(name, err);
  }
}

async function extract(c: Claim, deps: ProcessorDeps, signal: AbortSignal) {
  const { prisma, extraction } = deps;
  const version = await prisma.documentVersion.findUniqueOrThrow({
    where: { id: c.versionId },
    select: { documentId: true, number: true, storageKey: true, parsedText: true, document: { select: { type: true } } },
  });

  let text = version.parsedText;
  if (text === null) {
    const bytes = await stage('storage', signal, () => deps.storage.getObject(version.storageKey));
    const parsed = await stage('parse', signal, () => extraction.parsePdf(bytes));
    // Stored before the LLM call so a failed extraction still leaves the text for debugging and retries.
    const { count } = await prisma.documentVersion.updateMany({ where: owned(c), data: { parsedText: parsed } });
    if (count === 0) throw new Aborted('claim lost');
    text = parsed;
  }

  const docType: DocumentType = version.document.type;
  const outcome = await stage('extract', signal, async () =>
    extraction.extractDocument({ text, docType, config: extraction.llmConfigFromEnv() }),
  );
  return { extraction: outcome, documentId: version.documentId, number: version.number };
}

/** For Json columns: undefined leaves the column alone, null stores SQL NULL. */
function json(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull | undefined {
  if (value === undefined) return undefined;
  if (value === null) return Prisma.DbNull;
  // Boundary: prompts, raw LLM responses and normalized values are plain JSON by contract of @parse/extraction.
  return value as Prisma.InputJsonValue;
}

/** Re-reads ownership; used when the claim was lost before commit (superseded, or reaped and re-claimed). */
async function abandon(c: Claim, deps: ProcessorDeps): Promise<ProcessResult> {
  const version = await deps.prisma.documentVersion.findUnique({ where: { id: c.versionId }, select: { status: true } });
  const detail = version?.status === 'superseded' ? 'superseded' : 'claim lost';
  await finishRun(deps.prisma, c, { outcome: 'abandoned', error: detail });
  return { outcome: 'abandoned', attempt: c.attempt, detail };
}

async function finishRun(
  db: Prisma.TransactionClient | PrismaClient,
  c: Claim,
  data: Omit<Prisma.ExtractionRunUpdateManyMutationInput, 'finishedAt'>,
): Promise<void> {
  // Only a run still marked running: the reconciler may already have recorded "lease expired".
  await db.extractionRun.updateMany({ where: { id: c.runId, outcome: 'running' }, data: { ...data, finishedAt: new Date() } });
}

async function release(c: Claim, deps: ProcessorDeps, log: Logger): Promise<ProcessResult> {
  const released = await deps.prisma.$transaction(async (tx) => {
    const { count } = await tx.documentVersion.updateMany({ where: owned(c), data: { status: 'queued', leaseExpiresAt: null } });
    await finishRun(tx, c, { outcome: 'abandoned', error: 'worker shutdown' });
    return count === 1;
  });
  if (!released) return { outcome: 'abandoned', attempt: c.attempt, detail: 'claim lost' };
  try {
    await deps.enqueue?.(c.versionId, c.attempt + 1);
  } catch (err) {
    log.warn({ event: 'enqueue_failed', attempt: c.attempt, err }, 'could not re-enqueue released version; reconciler will');
  }
  return { outcome: 'released', attempt: c.attempt };
}

async function recordFailure(c: Claim, deps: ProcessorDeps, failure: Failure): Promise<ProcessResult> {
  const stillMine = await deps.prisma.$transaction(async (tx) => {
    const { count } = await tx.documentVersion.updateMany({
      where: owned(c),
      data: { status: 'failed', failureReason: failure.reason, leaseExpiresAt: null },
    });
    await finishRun(tx, c, {
      outcome: count === 1 ? 'failed' : 'abandoned',
      error: count === 1 ? failure.error : `claim lost; extraction had failed with ${failure.error}`,
      prompt: json(failure.debug.prompt),
      rawResponse: json(failure.debug.rawResponse),
    });
    return count === 1;
  });
  return stillMine
    ? { outcome: 'failed', attempt: c.attempt, detail: failure.reason }
    : { outcome: 'abandoned', attempt: c.attempt, detail: 'claim lost' };
}

interface LockedVersion {
  status: string;
  attempts: number;
}

async function commit(
  c: Claim,
  work: { extraction: ExtractionOutcome; documentId: string; number: number },
  deps: ProcessorDeps,
): Promise<ProcessResult> {
  const { extraction } = work;
  return deps.prisma.$transaction(
    async (tx) => {
      // The row lock serializes us against supersede (API upload) and lease reaping (reconciler).
      const [locked] = await tx.$queryRaw<LockedVersion[]>`
        SELECT status::text AS status, attempts FROM document_versions WHERE id = ${c.versionId} FOR UPDATE`;
      if (!locked || locked.status !== 'extracting' || locked.attempts !== c.attempt) {
        const detail = locked?.status === 'superseded' ? 'superseded' : 'claim lost';
        await finishRun(tx, c, { outcome: 'abandoned', error: detail });
        return { outcome: 'abandoned' as const, attempt: c.attempt, detail };
      }

      const base = await tx.documentVersion.findFirst({
        where: { documentId: work.documentId, number: { lt: work.number }, status: 'extracted' },
        orderBy: { number: 'desc' },
        select: {
          id: true,
          values: {
            select: {
              id: true,
              field: true,
              isGap: true,
              normalizedValue: true,
              evidenceQuote: true,
              gapReason: true,
              reviews: { orderBy: { createdAt: 'desc' }, take: 1 },
            },
          },
        },
      });
      const baseByField = new Map(base?.values.map((v) => [v.field, v]));

      const values: Prisma.ExtractedValueCreateManyInput[] = [];
      const reviews: Prisma.ReviewCreateManyInput[] = [];
      for (const field of extraction.fields) {
        const previous = baseByField.get(field.field);
        const changeKind = deps.extraction.compareToBase(
          previous && {
            field: previous.field,
            isGap: previous.isGap,
            // Boundary: normalizedValue is only ever written by this function, from a NormalizedValue.
            normalizedValue: previous.normalizedValue as NormalizedValue | null,
            evidenceQuote: previous.evidenceQuote,
            gapReason: previous.gapReason,
          },
          field,
        );
        const id = randomUUID();
        values.push({
          id,
          versionId: c.versionId,
          runId: c.runId,
          field: field.field,
          fieldType: field.fieldType,
          rawValue: field.rawValue,
          normalizedValue: json(field.normalizedValue) ?? Prisma.DbNull,
          evidenceQuote: field.evidenceQuote,
          evidenceStart: field.evidenceStart,
          evidenceEnd: field.evidenceEnd,
          isGap: field.isGap,
          gapReason: field.gapReason,
          changeKind,
          previousValueId: previous?.id ?? null,
        });
        const carried = previous?.reviews[0];
        if (changeKind === 'unchanged' && carried) {
          reviews.push({
            valueId: id,
            action: carried.action,
            correctedRaw: carried.correctedRaw,
            correctedNormalized: carried.correctedNormalized ?? Prisma.DbNull,
            note: carried.note,
            origin: 'carried_over',
            carriedFromReviewId: carried.id,
          });
        }
      }

      // The unique (versionId, field) key is the backstop; under the row lock + attempt check nothing can collide.
      const inserted = await tx.extractedValue.createMany({ data: values, skipDuplicates: true });
      if (inserted.count !== values.length) {
        throw new Error(`invariant: ${values.length - inserted.count} values already existed for version ${c.versionId}`);
      }
      if (reviews.length > 0) await tx.review.createMany({ data: reviews });

      await tx.documentVersion.update({
        where: { id: c.versionId },
        data: { status: 'extracted', baseVersionId: base?.id ?? null, leaseExpiresAt: null, failureReason: null },
      });
      await tx.extractionRun.update({
        where: { id: c.runId },
        data: {
          outcome: 'succeeded',
          provider: extraction.provider,
          model: extraction.model,
          prompt: json(extraction.prompt),
          rawResponse: json(extraction.rawResponse),
          finishedAt: new Date(),
        },
      });
      return {
        outcome: 'extracted' as const,
        attempt: c.attempt,
        baseVersionId: base?.id ?? null,
        detail: `${values.length} values, ${reviews.length} reviews carried over`,
      };
    },
    { timeout: COMMIT_TIMEOUT_MS },
  );
}
