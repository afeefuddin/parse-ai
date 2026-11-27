import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { FIELDS, type DocumentType, type ExtractionJobData, type NormalizedValue } from '@parse/contracts';
import { createPrismaClient, type PrismaClient, type VersionStatus } from '@parse/db';
import type { ComparableValue, ExtractedField, ExtractionOutcome, LlmConfig } from '@parse/extraction';
import type { Queue } from 'bullmq';
import { pino } from 'pino';
import type { TimingConfig } from '../../src/config.js';
import type { ExtractionDeps, ProcessorDeps } from '../../src/processor.js';
import { createS3Client, createS3Storage } from '../../src/storage.js';
import { TEST_ENV, TEST_S3_PREFIX } from './env.js';

const fixturesDir = fileURLToPath(new URL('../../../../fixtures/documents/', import.meta.url));

export const silentLogger = pino({ level: 'silent' });

export function testPrisma(): PrismaClient {
  return createPrismaClient(TEST_ENV.DATABASE_URL);
}

export function testS3(): S3Client {
  return createS3Client({
    endpoint: TEST_ENV.S3_ENDPOINT,
    region: TEST_ENV.S3_REGION,
    accessKeyId: TEST_ENV.S3_ACCESS_KEY,
    secretAccessKey: TEST_ENV.S3_SECRET_KEY,
    bucket: TEST_ENV.S3_BUCKET,
  });
}

export async function truncateAll(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE reviews, extracted_values, extraction_runs, document_versions, documents RESTART IDENTITY CASCADE',
  );
}

export async function uploadFixture(s3: S3Client, fixture: string): Promise<string> {
  const key = `${TEST_S3_PREFIX}${randomUUID()}-${fixture}`;
  const body = await readFile(`${fixturesDir}${fixture}`);
  await s3.send(new PutObjectCommand({ Bucket: TEST_ENV.S3_BUCKET, Key: key, Body: body, ContentType: 'application/pdf' }));
  return key;
}

export interface SeedVersionInput {
  documentId?: string;
  type?: DocumentType;
  number?: number;
  status?: VersionStatus;
  attempts?: number;
  attemptsAtLastRetry?: number;
  leaseExpiresAt?: Date | null;
  parsedText?: string | null;
  storageKey?: string;
}

/** Inserts the rows the API would have created (document + version) and returns the version id. */
export async function seedVersion(prisma: PrismaClient, input: SeedVersionInput = {}): Promise<{ versionId: string; documentId: string }> {
  const type = input.type ?? 'invoice';
  const documentId =
    input.documentId ?? (await prisma.document.create({ data: { type, title: `test ${type}` }, select: { id: true } })).id;
  const version = await prisma.documentVersion.create({
    data: {
      documentId,
      number: input.number ?? 1,
      status: input.status ?? 'queued',
      storageKey: input.storageKey ?? `${TEST_S3_PREFIX}missing-${randomUUID()}.pdf`,
      sha256: 'test',
      byteSize: 1,
      attempts: input.attempts ?? 0,
      attemptsAtLastRetry: input.attemptsAtLastRetry ?? 0,
      leaseExpiresAt: input.leaseExpiresAt ?? null,
      parsedText: input.parsedText ?? null,
    },
    select: { id: true },
  });
  return { versionId: version.id, documentId };
}

// ---- Fake extraction ----

type FieldOverride = Partial<Omit<ExtractedField, 'field' | 'fieldType'>>;

const INVOICE_V1: Record<string, { raw: string; normalized: NormalizedValue; quote: string }> = {
  invoice_number: { raw: 'INV-2025-0147', normalized: 'INV-2025-0147', quote: 'Invoice Number: INV-2025-0147' },
  issue_date: { raw: 'March 1, 2025', normalized: '2025-03-01', quote: 'Issue Date: March 1, 2025' },
  due_date: { raw: 'March 31, 2025', normalized: '2025-03-31', quote: 'Due Date: March 31, 2025' },
  vendor_name: { raw: 'Acme Supply Co.', normalized: 'Acme Supply Co.', quote: 'From: Acme Supply Co.' },
  total_amount: {
    raw: '$5,230.29',
    normalized: { amount: '5230.29', currency: 'USD' },
    quote: 'Total Due: $5,230.29',
  },
};

/** One plausible extracted field per invoice field; overrides change individual fields (e.g. for a v2). */
export function invoiceFields(overrides: Record<string, FieldOverride> = {}): ExtractedField[] {
  return FIELDS.invoice.map(({ field, type }) => {
    const v = INVOICE_V1[field];
    if (!v) throw new Error(`no fixture value for ${field}`);
    return {
      field,
      fieldType: type,
      isGap: false,
      rawValue: v.raw,
      normalizedValue: v.normalized,
      evidenceQuote: v.quote,
      evidenceStart: 0,
      evidenceEnd: v.quote.length,
      gapReason: null,
      ...overrides[field],
    };
  });
}

export function outcomeOf(fields: ExtractedField[]): ExtractionOutcome {
  return {
    provider: 'fake',
    model: 'fake-model',
    prompt: { system: 'system prompt', user: 'user prompt' },
    rawResponse: { fields: fields.map((f) => ({ field: f.field, value: f.rawValue })) },
    fields,
  };
}

/** Mirrors the documented compareToBase contract so worker tests don't depend on the extraction package. */
export function fakeCompareToBase(base: ComparableValue | undefined, next: ComparableValue): 'new' | 'unchanged' | 'changed' {
  if (!base) return 'new';
  if (base.isGap && next.isGap) return base.gapReason === next.gapReason ? 'unchanged' : 'changed';
  if (base.isGap !== next.isGap) return 'changed';
  const collapse = (s: string | null) => (s ?? '').replace(/\s+/g, ' ').trim();
  const sameQuote = collapse(base.evidenceQuote) === collapse(next.evidenceQuote);
  const sameValue = JSON.stringify(base.normalizedValue) === JSON.stringify(next.normalizedValue);
  return sameQuote && sameValue ? 'unchanged' : 'changed';
}

export interface FakeExtraction extends ExtractionDeps {
  calls: { parsePdf: number; extractDocument: number };
}

export function fakeExtraction(
  extract: (input: { text: string; docType: DocumentType }) => Promise<ExtractionOutcome> = async () =>
    outcomeOf(invoiceFields()),
  parse: (bytes: Uint8Array) => Promise<string> = async (bytes) => `PARSED ${bytes.byteLength} bytes`,
): FakeExtraction {
  const calls = { parsePdf: 0, extractDocument: 0 };
  const config: LlmConfig = { provider: 'mock', model: 'fake-model' };
  return {
    calls,
    parsePdf: (bytes) => {
      calls.parsePdf += 1;
      return parse(bytes);
    },
    extractDocument: (input) => {
      calls.extractDocument += 1;
      return extract(input);
    },
    compareToBase: fakeCompareToBase,
    llmConfigFromEnv: () => config,
  };
}

export const FAST_TIMING: TimingConfig = { leaseMs: 30_000, heartbeatMs: 10_000, reconcileIntervalMs: 15_000, maxAttempts: 3 };

export function processorDeps(
  prisma: PrismaClient,
  s3: S3Client,
  extraction: ExtractionDeps,
  overrides: Partial<ProcessorDeps> = {},
): ProcessorDeps {
  return {
    prisma,
    storage: createS3Storage(s3, TEST_ENV.S3_BUCKET),
    extraction,
    timing: FAST_TIMING,
    workerId: 'test-worker',
    logger: silentLogger,
    ...overrides,
  };
}

export function deferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

export async function waitFor<T>(
  check: () => Promise<T | undefined | null | false>,
  { timeoutMs = 20_000, intervalMs = 100, what = 'condition' } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** FLUSHDB on this suite's Redis DB index only (the queue connection is bound to it). */
export async function flushRedis(queue: Queue<ExtractionJobData>): Promise<void> {
  const client = await queue.getBackend().client;
  await client.runCommand('flushdb', []);
}
