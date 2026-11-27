import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DocumentDetailDto, Progress, ReviewResponseDto, VersionDetailDto } from '@parse/contracts';
import { createHarness, fixture, simulateExtraction, uploadInvoice, type Harness } from './helpers.js';

let h: Harness;

beforeAll(async () => {
  h = createHarness();
  await h.storage.ensureBucket();
});
afterAll(async () => h.close());
beforeEach(async () => h.reset());

async function extractedInvoice() {
  const doc = await uploadInvoice(h);
  const ids = await simulateExtraction(h.prisma, doc.currentVersion.id);
  return { doc, ids };
}

const review = (valueId: string, body: object) => request(h.app).post(`/values/${valueId}/review`).send(body);

describe('POST /values/:id/review', () => {
  it('approves a value with a note', async () => {
    const { ids } = await extractedInvoice();
    const res = await review(ids.total_amount!, { action: 'approve', note: 'matches PDF' });
    expect(res.status).toBe(201);
    const body = res.body as ReviewResponseDto;
    expect(body.value).toMatchObject({
      state: 'approved',
      latestReview: { action: 'approved', origin: 'manual', note: 'matches PDF', carriedFromVersion: null },
      effectiveValue: { raw: '$5,230.29', normalized: { amount: '5230.29', currency: 'USD' } },
    });
    expect(body.progress).toMatchObject({ approved: 1, pending: 4, total: 5 });
  });

  it('approving a gap confirms it is absent', async () => {
    const { ids } = await extractedInvoice();
    const res = await review(ids.vendor_name!, { action: 'approve' }).expect(201);
    expect(res.body.value).toMatchObject({ isGap: true, state: 'approved', effectiveValue: null });
    expect(res.body.progress).toMatchObject({ approved: 1, gaps: 1 });
  });

  it('approve then correct: both reviews are stored and the latest wins', async () => {
    const { ids } = await extractedInvoice();
    const valueId = ids.total_amount!;
    await review(valueId, { action: 'approve' }).expect(201);
    const res = await review(valueId, { action: 'correct', value: '$5,300.25', note: 'credit applied' });
    expect(res.status).toBe(201);
    const { value } = res.body as ReviewResponseDto;
    expect(value.state).toBe('corrected');
    expect(value.rawValue).toBe('$5,230.29');
    expect(value.effectiveValue).toEqual({ raw: '$5,300.25', normalized: { amount: '5300.25', currency: 'USD' } });
    expect(value.reviews.map((r) => r.action)).toEqual(['approved', 'corrected']);
    expect(await h.prisma.review.count({ where: { valueId } })).toBe(2);
  });

  it('correcting a gap fills it', async () => {
    const { ids } = await extractedInvoice();
    const res = await review(ids.vendor_name!, { action: 'correct', value: 'Acme Supplies LLC' }).expect(201);
    expect(res.body.value).toMatchObject({ isGap: true, state: 'corrected', effectiveValue: { raw: 'Acme Supplies LLC' } });
  });

  it('rejects a correction that does not normalize for the field type', async () => {
    const { ids } = await extractedInvoice();
    const res = await review(ids.due_date!, { action: 'correct', value: 'sometime soon' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_correction');
    expect(await h.prisma.review.count()).toBe(0);
  });

  it('409s for values of an older version (read-only)', async () => {
    const { doc, ids } = await extractedInvoice();
    await request(h.app)
      .post(`/documents/${doc.id}/versions`)
      .attach('file', fixture('invoice-001.v2.pdf'), { filename: 'invoice-001.v2.pdf', contentType: 'application/pdf' })
      .expect(201);

    const res = await review(ids.total_amount!, { action: 'approve' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('version_not_reviewable');
    expect(await h.prisma.review.count()).toBe(0);
  });

  it('validates the body and 404s for unknown values', async () => {
    const { ids } = await extractedInvoice();
    const bad = await review(ids.total_amount!, { action: 'correct' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('validation_error');

    const malformed = await request(h.app)
      .post(`/values/${ids.total_amount}/review`)
      .set('content-type', 'application/json')
      .send('{"action":');
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe('invalid_body');

    const missing = await review('00000000-0000-0000-0000-000000000000', { action: 'approve' });
    expect(missing.status).toBe(404);
  });
});

describe('progress and carry-over read model', () => {
  it('buckets values exclusively across carried-over, manual, pending and gaps', async () => {
    const { doc, ids: v1 } = await extractedInvoice();
    const v1Review = await h.prisma.review.create({
      data: { valueId: v1.invoice_number!, action: 'approved', origin: 'manual', note: 'checked' },
    });

    const v2Doc = (
      await request(h.app)
        .post(`/documents/${doc.id}/versions`)
        .attach('file', fixture('invoice-001.v2.pdf'), { filename: 'invoice-001.v2.pdf', contentType: 'application/pdf' })
        .expect(201)
    ).body as DocumentDetailDto;
    const v2 = await simulateExtraction(h.prisma, v2Doc.currentVersion.id, {
      baseVersionId: doc.currentVersion.id,
      previousByField: v1,
    });
    // What the worker writes for an unchanged field: a copy of the base review.
    await h.prisma.review.create({
      data: { valueId: v2.invoice_number!, action: 'approved', origin: 'carried_over', carriedFromReviewId: v1Review.id, note: 'checked' },
    });
    await h.prisma.review.create({ data: { valueId: v2.issue_date!, action: 'approved', origin: 'manual' } });
    await h.prisma.review.create({
      data: { valueId: v2.due_date!, action: 'corrected', origin: 'manual', correctedRaw: 'April 30, 2025', correctedNormalized: '2025-04-30' },
    });

    const progress = (await request(h.app).get(`/documents/${doc.id}/progress`).expect(200)).body as Progress;
    expect(progress).toEqual({ pending: 2, approved: 1, corrected: 1, carried_over: 1, gaps: 1, total: 5 });

    const detail = (await request(h.app).get(`/documents/${doc.id}`).expect(200)).body as DocumentDetailDto;
    expect(detail.currentVersion).toMatchObject({ number: 2, baseVersion: 1, reviewable: true, progress });
    const byField = Object.fromEntries(detail.currentVersion.values.map((v) => [v.field, v]));
    expect(byField.invoice_number).toMatchObject({
      state: 'carried_over',
      latestReview: { origin: 'carried_over', carriedFromVersion: 1 },
      previous: { versionNumber: 1, valueId: v1.invoice_number, latestReview: { id: v1Review.id, note: 'checked' } },
    });
    expect(byField.due_date).toMatchObject({ state: 'corrected', effectiveValue: { raw: 'April 30, 2025', normalized: '2025-04-30' } });
    expect(byField.vendor_name).toMatchObject({ state: 'pending', isGap: true, effectiveValue: null });

    const [summary] = (await request(h.app).get('/documents').expect(200)).body;
    expect(summary.progress).toEqual(progress);

    const old = (await request(h.app).get(`/documents/${doc.id}/versions/1`).expect(200)).body as VersionDetailDto;
    expect(old).toMatchObject({ number: 1, status: 'extracted', reviewable: false });
    expect(old.progress).toMatchObject({ approved: 1, pending: 4, total: 5 });
  });
});
