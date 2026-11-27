import type { S3Client } from '@aws-sdk/client-s3';
import type { PrismaClient } from '@parse/db';
import { ExtractionError } from '@parse/extraction';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { processVersion } from '../../src/processor.js';
import {
  deferred,
  fakeExtraction,
  invoiceFields,
  outcomeOf,
  processorDeps,
  seedVersion,
  testPrisma,
  testS3,
  truncateAll,
  uploadFixture,
  waitFor,
} from '../support/fixtures.js';

let prisma: PrismaClient;
let s3: S3Client;
let invoiceKey: string;

beforeAll(async () => {
  prisma = testPrisma();
  s3 = testS3();
  invoiceKey = await uploadFixture(s3, 'invoice-001.pdf');
});

afterAll(async () => {
  await prisma.$disconnect();
  s3.destroy();
});

beforeEach(async () => {
  await truncateAll(prisma);
});

async function valuesOf(versionId: string) {
  return prisma.extractedValue.findMany({ where: { versionId }, include: { reviews: true }, orderBy: { field: 'asc' } });
}

describe('processVersion: single attempt', () => {
  it('extracts a queued version: one value per field, a succeeded run with prompt and raw response', async () => {
    const { versionId } = await seedVersion(prisma, { storageKey: invoiceKey });
    const extraction = fakeExtraction();

    const result = await processVersion(versionId, processorDeps(prisma, s3, extraction));

    expect(result).toMatchObject({ outcome: 'extracted', attempt: 1 });
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: 'extracted', attempts: 1, leaseExpiresAt: null, failureReason: null, baseVersionId: null });
    expect(version.parsedText).toMatch(/^PARSED \d+ bytes$/);
    const values = await valuesOf(versionId);
    expect(values.map((v) => v.field)).toEqual(['due_date', 'invoice_number', 'issue_date', 'total_amount', 'vendor_name']);
    expect(values.every((v) => v.changeKind === 'new' && v.previousValueId === null)).toBe(true);
    expect(values.find((v) => v.field === 'total_amount')?.normalizedValue).toEqual({ amount: '5230.29', currency: 'USD' });
    const runs = await prisma.extractionRun.findMany({ where: { versionId } });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      attempt: 1,
      workerId: 'test-worker',
      outcome: 'succeeded',
      provider: 'fake',
      model: 'fake-model',
      prompt: { system: 'system prompt', user: 'user prompt' },
      error: null,
    });
    expect(runs[0]?.rawResponse).toBeTruthy();
    expect(runs[0]?.finishedAt).toBeInstanceOf(Date);
    expect(values.every((v) => v.runId === runs[0]?.id)).toBe(true);
  });

  it('records an extraction error as a failed version with a readable reason, keeping parsed text and debug data', async () => {
    const { versionId } = await seedVersion(prisma, { storageKey: invoiceKey });
    const extraction = fakeExtraction(async () => {
      throw new ExtractionError('llm_error', 'upstream 503', {
        prompt: { system: 's', user: 'u' },
        rawResponse: { body: 'Service Unavailable' },
      });
    });

    const result = await processVersion(versionId, processorDeps(prisma, s3, extraction));

    expect(result).toMatchObject({ outcome: 'failed', attempt: 1 });
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: 'failed', failureReason: 'LLM request failed: upstream 503', leaseExpiresAt: null });
    expect(version.parsedText).toMatch(/^PARSED/);
    const [run] = await prisma.extractionRun.findMany({ where: { versionId } });
    expect(run).toMatchObject({
      outcome: 'failed',
      error: 'llm_error: upstream 503',
      prompt: { system: 's', user: 'u' },
      rawResponse: { body: 'Service Unavailable' },
    });
    expect(await valuesOf(versionId)).toHaveLength(0);
  });

  it('fails with a storage reason when the PDF is missing from S3', async () => {
    const { versionId } = await seedVersion(prisma);
    const extraction = fakeExtraction();

    const result = await processVersion(versionId, processorDeps(prisma, s3, extraction));

    expect(result.outcome).toBe('failed');
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version.failureReason).toMatch(/^Could not read the PDF from storage: /);
    expect(extraction.calls.extractDocument).toBe(0);
  });

  it('fails with a parse reason when the PDF cannot be parsed', async () => {
    const { versionId } = await seedVersion(prisma, { storageKey: invoiceKey });
    const extraction = fakeExtraction(undefined, async () => {
      throw new Error('Invalid PDF structure');
    });

    await processVersion(versionId, processorDeps(prisma, s3, extraction));

    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: 'failed', failureReason: 'PDF could not be parsed: Invalid PDF structure', parsedText: null });
  });

  it('reuses stored parsed text instead of downloading and parsing again', async () => {
    const { versionId } = await seedVersion(prisma, { parsedText: 'stored text', attempts: 1 });
    let seenText = '';
    const extraction = fakeExtraction(async ({ text }) => {
      seenText = text;
      return outcomeOf(invoiceFields());
    });

    const result = await processVersion(versionId, processorDeps(prisma, s3, extraction));

    expect(result).toMatchObject({ outcome: 'extracted', attempt: 2 });
    expect(seenText).toBe('stored text');
    expect(extraction.calls.parsePdf).toBe(0);
  });
});

describe('processVersion: claims and duplicates', () => {
  it('skips a version that was already extracted (duplicate job) without touching it', async () => {
    const { versionId } = await seedVersion(prisma, { storageKey: invoiceKey });
    const extraction = fakeExtraction();
    await processVersion(versionId, processorDeps(prisma, s3, extraction));

    const second = await processVersion(versionId, processorDeps(prisma, s3, extraction));

    expect(second.outcome).toBe('skipped');
    expect(extraction.calls.extractDocument).toBe(1);
    expect(await valuesOf(versionId)).toHaveLength(5);
    expect(await prisma.extractionRun.count({ where: { versionId } })).toBe(1);
  });

  it('lets exactly one of two concurrent workers process the same version', async () => {
    const { versionId } = await seedVersion(prisma, { storageKey: invoiceKey });
    const extraction = fakeExtraction();

    const results = await Promise.all([
      processVersion(versionId, processorDeps(prisma, s3, extraction, { workerId: 'w1' })),
      processVersion(versionId, processorDeps(prisma, s3, extraction, { workerId: 'w2' })),
    ]);

    expect(results.map((r) => r.outcome).sort()).toEqual(['extracted', 'skipped']);
    expect(await valuesOf(versionId)).toHaveLength(5);
    expect(await prisma.extractionRun.count({ where: { versionId } })).toBe(1);
  });

  it('marks a queued version with no attempts left as failed instead of claiming it', async () => {
    const { versionId } = await seedVersion(prisma, { attempts: 3 });
    const extraction = fakeExtraction();

    const result = await processVersion(versionId, processorDeps(prisma, s3, extraction));

    expect(result.outcome).toBe('exhausted');
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: 'failed', failureReason: 'Extraction failed after 3 attempts', attempts: 3 });
    expect(await prisma.extractionRun.count({ where: { versionId } })).toBe(0);
  });

  it('counts the attempt budget from the last retry', async () => {
    const { versionId } = await seedVersion(prisma, { storageKey: invoiceKey, attempts: 3, attemptsAtLastRetry: 3 });

    const result = await processVersion(versionId, processorDeps(prisma, s3, fakeExtraction()));

    expect(result).toMatchObject({ outcome: 'extracted', attempt: 4 });
    expect(await prisma.extractionRun.findFirst({ where: { versionId } })).toMatchObject({ attempt: 4 });
  });

  it('ignores versions that are not queued (superseded, failed, extracting)', async () => {
    const extraction = fakeExtraction();
    for (const status of ['superseded', 'failed', 'extracting'] as const) {
      const leaseExpiresAt = status === 'extracting' ? new Date(Date.now() + 60_000) : null;
      const { versionId } = await seedVersion(prisma, { status, leaseExpiresAt });
      expect((await processVersion(versionId, processorDeps(prisma, s3, extraction))).outcome).toBe('skipped');
    }
    expect(extraction.calls.extractDocument).toBe(0);
  });

  it('skips a job whose version does not exist', async () => {
    const result = await processVersion('00000000-0000-0000-0000-000000000000', processorDeps(prisma, s3, fakeExtraction()));
    expect(result.outcome).toBe('skipped');
  });
});

describe('processVersion: losing the claim mid-extraction', () => {
  it('abandons a version superseded while the LLM call was running and writes no values', async () => {
    const { versionId } = await seedVersion(prisma, { storageKey: invoiceKey });
    const started = deferred();
    const release = deferred();
    const extraction = fakeExtraction(async () => {
      started.resolve();
      await release.promise;
      return outcomeOf(invoiceFields());
    });

    const processing = processVersion(versionId, processorDeps(prisma, s3, extraction));
    await started.promise;
    await prisma.documentVersion.update({ where: { id: versionId }, data: { status: 'superseded', leaseExpiresAt: null } });
    release.resolve();
    const result = await processing;

    expect(result).toMatchObject({ outcome: 'abandoned', attempt: 1, detail: 'superseded' });
    expect(await valuesOf(versionId)).toHaveLength(0);
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).toMatchObject({ status: 'superseded' });
    expect(await prisma.extractionRun.findFirst({ where: { versionId } })).toMatchObject({ outcome: 'abandoned', error: 'superseded' });
  });

  it('aborts on the heartbeat that finds the claim gone, without waiting for the LLM', async () => {
    const { versionId } = await seedVersion(prisma, { storageKey: invoiceKey });
    const started = deferred();
    const never = deferred<never>();
    const extraction = fakeExtraction(async () => {
      started.resolve();
      return never.promise;
    });
    const timing = { leaseMs: 1_000, heartbeatMs: 50, reconcileIntervalMs: 15_000, maxAttempts: 3 };

    const processing = processVersion(versionId, processorDeps(prisma, s3, extraction, { timing }));
    await started.promise;
    // As if the lease had been reaped and another worker had claimed attempt 2.
    await prisma.documentVersion.update({ where: { id: versionId }, data: { attempts: 2 } });
    const result = await processing;

    expect(result).toMatchObject({ outcome: 'abandoned', attempt: 1, detail: 'claim lost' });
    expect(await valuesOf(versionId)).toHaveLength(0);
    expect(await prisma.extractionRun.findFirst({ where: { versionId } })).toMatchObject({ outcome: 'abandoned', error: 'claim lost' });
  });

  it('renews the lease while extraction runs', async () => {
    const { versionId } = await seedVersion(prisma, { storageKey: invoiceKey });
    const started = deferred();
    const release = deferred();
    const extraction = fakeExtraction(async () => {
      started.resolve();
      await release.promise;
      return outcomeOf(invoiceFields());
    });
    const timing = { leaseMs: 1_000, heartbeatMs: 50, reconcileIntervalMs: 15_000, maxAttempts: 3 };

    const processing = processVersion(versionId, processorDeps(prisma, s3, extraction, { timing }));
    await started.promise;
    const first = (await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).leaseExpiresAt;
    const renewed = await waitFor(async () => {
      const lease = (await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).leaseExpiresAt;
      return lease && first && lease > first ? lease : null;
    }, { what: 'lease renewal' });
    release.resolve();

    expect(renewed.getTime()).toBeGreaterThan(first?.getTime() ?? 0);
    expect((await processing).outcome).toBe('extracted');
  });

  it('does not claim a job picked up after shutdown began', async () => {
    const { versionId } = await seedVersion(prisma, { storageKey: invoiceKey });
    const shutdown = new AbortController();
    shutdown.abort();

    const result = await processVersion(versionId, processorDeps(prisma, s3, fakeExtraction(), { signal: shutdown.signal }));

    expect(result).toMatchObject({ outcome: 'skipped', detail: 'worker shutting down' });
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).toMatchObject({ status: 'queued', attempts: 0 });
  });

  it('on shutdown returns its claimed version to queued and asks for it to be re-enqueued', async () => {
    const { versionId } = await seedVersion(prisma, { storageKey: invoiceKey });
    const started = deferred();
    const never = deferred<never>();
    const extraction = fakeExtraction(async () => {
      started.resolve();
      return never.promise;
    });
    const shutdown = new AbortController();
    const enqueued: Array<[string, number]> = [];

    const processing = processVersion(
      versionId,
      processorDeps(prisma, s3, extraction, {
        signal: shutdown.signal,
        enqueue: async (id, attempt) => {
          enqueued.push([id, attempt]);
        },
      }),
    );
    await started.promise;
    shutdown.abort();
    const result = await processing;

    expect(result).toMatchObject({ outcome: 'released', attempt: 1 });
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).toMatchObject({
      status: 'queued',
      leaseExpiresAt: null,
      attempts: 1,
    });
    expect(await prisma.extractionRun.findFirst({ where: { versionId } })).toMatchObject({ outcome: 'abandoned', error: 'worker shutdown' });
    expect(enqueued).toEqual([[versionId, 2]]);
  });
});

describe('processVersion: re-extraction carry-over', () => {
  async function extractV1WithReviews(documentId?: string) {
    const v1 = await seedVersion(prisma, { storageKey: invoiceKey, ...(documentId ? { documentId } : {}) });
    await processVersion(v1.versionId, processorDeps(prisma, s3, fakeExtraction()));
    const values = await valuesOf(v1.versionId);
    const byField = new Map(values.map((v) => [v.field, v]));
    // invoice_number: approved; vendor_name: approved then corrected (latest wins); due_date: approved.
    await prisma.review.create({ data: { valueId: byField.get('invoice_number')!.id, action: 'approved' } });
    await prisma.review.create({ data: { valueId: byField.get('vendor_name')!.id, action: 'approved' } });
    const correction = await prisma.review.create({
      data: {
        valueId: byField.get('vendor_name')!.id,
        action: 'corrected',
        correctedRaw: 'ACME Supply Company',
        correctedNormalized: 'ACME Supply Company',
        note: 'legal name',
      },
    });
    await prisma.review.create({ data: { valueId: byField.get('due_date')!.id, action: 'approved' } });
    return { ...v1, byField, correction };
  }

  const V2_CHANGES = {
    due_date: { rawValue: 'April 14, 2025', normalizedValue: '2025-04-14', evidenceQuote: 'Due Date: April 14, 2025' },
    total_amount: {
      rawValue: '$5,480.29',
      normalizedValue: { amount: '5480.29', currency: 'USD' },
      evidenceQuote: 'Total Due: $5,480.29',
    },
  };

  it('v2 with changed due_date/total_amount: 2 changed and pending, 3 unchanged with carried-over reviews', async () => {
    const v1 = await extractV1WithReviews();
    const v2 = await seedVersion(prisma, { documentId: v1.documentId, number: 2, storageKey: invoiceKey });

    const result = await processVersion(v2.versionId, processorDeps(prisma, s3, fakeExtraction(async () => outcomeOf(invoiceFields(V2_CHANGES)))));

    expect(result).toMatchObject({ outcome: 'extracted', baseVersionId: v1.versionId });
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: v2.versionId } })).toMatchObject({ baseVersionId: v1.versionId });
    const values = await valuesOf(v2.versionId);
    const byField = new Map(values.map((v) => [v.field, v]));
    for (const field of ['due_date', 'total_amount']) {
      expect(byField.get(field)).toMatchObject({ changeKind: 'changed', previousValueId: v1.byField.get(field)!.id });
      expect(byField.get(field)?.reviews).toHaveLength(0);
    }
    for (const field of ['invoice_number', 'issue_date', 'vendor_name']) {
      expect(byField.get(field)).toMatchObject({ changeKind: 'unchanged', previousValueId: v1.byField.get(field)!.id });
    }
    expect(byField.get('invoice_number')?.reviews).toEqual([
      expect.objectContaining({ action: 'approved', origin: 'carried_over' }),
    ]);
    // issue_date had no review in v1, so there is nothing to carry: stays pending.
    expect(byField.get('issue_date')?.reviews).toHaveLength(0);
    expect(byField.get('vendor_name')?.reviews).toEqual([
      expect.objectContaining({
        action: 'corrected',
        origin: 'carried_over',
        correctedRaw: 'ACME Supply Company',
        correctedNormalized: 'ACME Supply Company',
        note: 'legal name',
        carriedFromReviewId: v1.correction.id,
      }),
    ]);
    // v1 is untouched.
    expect(await prisma.review.count({ where: { value: { versionId: v1.versionId } } })).toBe(4);
  });

  it('v3 uploaded while v2 extracts: v2 is superseded with no values and v3 is diffed against v1', async () => {
    const v1 = await extractV1WithReviews();
    const v2 = await seedVersion(prisma, { documentId: v1.documentId, number: 2, storageKey: invoiceKey });
    const started = deferred();
    const release = deferred();
    const v2Processing = processVersion(
      v2.versionId,
      processorDeps(prisma, s3, fakeExtraction(async () => {
        started.resolve();
        await release.promise;
        return outcomeOf(invoiceFields(V2_CHANGES));
      })),
    );
    await started.promise;
    // What the API does on a new upload: create v3 and supersede in-flight older versions in one transaction.
    const v3 = await prisma.$transaction(async (tx) => {
      const created = await seedVersion(tx as unknown as PrismaClient, { documentId: v1.documentId, number: 3, storageKey: invoiceKey });
      await tx.documentVersion.update({ where: { id: v2.versionId }, data: { status: 'superseded', supersededById: created.versionId, leaseExpiresAt: null } });
      return created;
    });
    release.resolve();

    expect((await v2Processing).outcome).toBe('abandoned');
    expect(await valuesOf(v2.versionId)).toHaveLength(0);

    const v3Result = await processVersion(v3.versionId, processorDeps(prisma, s3, fakeExtraction()));

    expect(v3Result).toMatchObject({ outcome: 'extracted', baseVersionId: v1.versionId });
    const v3Values = await valuesOf(v3.versionId);
    expect(v3Values.every((v) => v.changeKind === 'unchanged')).toBe(true);
    expect(v3Values.filter((v) => v.reviews.length === 1).map((v) => v.field).sort()).toEqual(['due_date', 'invoice_number', 'vendor_name']);
  });

  it('carries gaps over when both versions report the same gap reason', async () => {
    const gap = { isGap: true, rawValue: null, normalizedValue: null, evidenceQuote: null, evidenceStart: null, evidenceEnd: null, gapReason: 'not stated' };
    const v1 = await seedVersion(prisma, { storageKey: invoiceKey });
    await processVersion(v1.versionId, processorDeps(prisma, s3, fakeExtraction(async () => outcomeOf(invoiceFields({ due_date: gap })))));
    const v1Gap = await prisma.extractedValue.findFirstOrThrow({ where: { versionId: v1.versionId, field: 'due_date' } });
    expect(v1Gap).toMatchObject({ isGap: true, normalizedValue: null, gapReason: 'not stated' });
    await prisma.review.create({ data: { valueId: v1Gap.id, action: 'corrected', correctedRaw: 'March 31, 2025', correctedNormalized: '2025-03-31' } });
    const v2 = await seedVersion(prisma, { documentId: v1.documentId, number: 2, storageKey: invoiceKey });

    await processVersion(v2.versionId, processorDeps(prisma, s3, fakeExtraction(async () => outcomeOf(invoiceFields({ due_date: gap })))));

    const v2Gap = await prisma.extractedValue.findFirstOrThrow({ where: { versionId: v2.versionId, field: 'due_date' }, include: { reviews: true } });
    expect(v2Gap).toMatchObject({ changeKind: 'unchanged', isGap: true });
    expect(v2Gap.reviews).toEqual([expect.objectContaining({ origin: 'carried_over', correctedNormalized: '2025-03-31' })]);
  });
});
