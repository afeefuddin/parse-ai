import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import request from 'supertest';
import { FIELDS, type DocumentDetailDto } from '@parse/contracts';
import { createPrismaClient, type Prisma, type PrismaClient } from '@parse/db';
import { createApp } from '../../src/app.js';
import { createBullQueue, type ExtractionQueue } from '../../src/queue.js';
import { createS3Storage } from '../../src/storage.js';

const env = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} missing in test env`);
  return v;
};

export const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../../../fixtures/documents/${name}`, import.meta.url)));

export const logger = pino({ level: 'silent' });

export function createHarness() {
  const prisma = createPrismaClient(env('DATABASE_URL'));
  const storage = createS3Storage({
    endpoint: env('S3_ENDPOINT'),
    region: env('S3_REGION'),
    accessKeyId: env('S3_ACCESS_KEY'),
    secretAccessKey: env('S3_SECRET_KEY'),
    bucket: env('S3_BUCKET'),
  });
  const queue = createBullQueue({ redisUrl: env('REDIS_URL'), logger });
  const redis = new Redis(env('REDIS_URL'));

  const appWith = (q: ExtractionQueue = queue) => createApp({ prisma, storage, queue: q, logger });

  return {
    prisma,
    storage,
    queue,
    app: appWith(),
    appWith,
    /** Every stored PDF key; uploads that fail must leave none behind. */
    async storedKeys(): Promise<string[]> {
      const out = await storage.client.send(new ListObjectsV2Command({ Bucket: env('S3_BUCKET'), Prefix: 'documents/' }));
      return (out.Contents ?? []).map((o) => o.Key ?? '').sort();
    },
    async reset() {
      await prisma.$executeRawUnsafe(
        'TRUNCATE reviews, extracted_values, extraction_runs, document_versions, documents RESTART IDENTITY CASCADE',
      );
      await redis.flushdb();
    },
    async close() {
      await queue.close();
      redis.disconnect();
      await prisma.$disconnect();
    },
  };
}

export type Harness = ReturnType<typeof createHarness>;

export async function uploadInvoice(h: Harness, name = 'invoice-001.pdf'): Promise<DocumentDetailDto> {
  const res = await request(h.app)
    .post('/documents')
    .field('type', 'invoice')
    .attach('file', fixture(name), { filename: name, contentType: 'application/pdf' })
    .expect(201);
  return res.body as DocumentDetailDto;
}

interface SimulatedValue {
  field: string;
  rawValue?: string;
  normalizedValue?: Prisma.InputJsonValue;
  quote?: string;
  gapReason?: string;
}

const INVOICE_V1: SimulatedValue[] = [
  { field: 'invoice_number', rawValue: 'INV-001', normalizedValue: 'INV-001', quote: 'Invoice Number: INV-001' },
  { field: 'issue_date', rawValue: 'March 1, 2025', normalizedValue: '2025-03-01', quote: 'Issue Date: March 1, 2025' },
  { field: 'due_date', rawValue: 'March 31, 2025', normalizedValue: '2025-03-31', quote: 'Due Date: March 31, 2025' },
  { field: 'vendor_name', gapReason: 'vendor not stated' },
  {
    field: 'total_amount',
    rawValue: '$5,230.29',
    normalizedValue: { amount: '5230.29', currency: 'USD' },
    quote: 'Total Due: $5,230.29',
  },
];

/** Writes what the worker would commit for an extracted invoice version. Returns value ids by field. */
export async function simulateExtraction(
  prisma: PrismaClient,
  versionId: string,
  opts: { values?: SimulatedValue[]; baseVersionId?: string; previousByField?: Record<string, string> } = {},
): Promise<Record<string, string>> {
  const values = opts.values ?? INVOICE_V1;
  const types = new Map(FIELDS.invoice.map((f) => [f.field, f.type]));
  const run = await prisma.extractionRun.create({
    data: { versionId, attempt: 1, outcome: 'succeeded', finishedAt: new Date() },
  });
  const ids: Record<string, string> = {};
  for (const v of values) {
    const previousValueId = opts.previousByField?.[v.field];
    const created = await prisma.extractedValue.create({
      data: {
        versionId,
        runId: run.id,
        field: v.field,
        fieldType: types.get(v.field) ?? 'string',
        rawValue: v.rawValue ?? null,
        normalizedValue: v.normalizedValue,
        evidenceQuote: v.quote ?? null,
        evidenceStart: v.quote ? 0 : null,
        evidenceEnd: v.quote ? v.quote.length : null,
        isGap: v.gapReason !== undefined,
        gapReason: v.gapReason ?? null,
        changeKind: previousValueId ? 'unchanged' : 'new',
        previousValueId: previousValueId ?? null,
      },
    });
    ids[v.field] = created.id;
  }
  await prisma.documentVersion.update({
    where: { id: versionId },
    data: { status: 'extracted', attempts: 1, parsedText: 'parsed', baseVersionId: opts.baseVersionId ?? null },
  });
  return ids;
}
