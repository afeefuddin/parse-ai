import { HeadObjectCommand } from '@aws-sdk/client-s3';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { extractionJobId, type DocumentDetailDto, type DocumentSummaryDto, type VersionDetailDto } from '@parse/contracts';
import { createBullQueue } from '../../src/queue.js';
import { createHarness, fixture, logger, simulateExtraction, uploadInvoice, type Harness } from './helpers.js';

let h: Harness;

beforeAll(async () => {
  h = createHarness();
  await h.storage.ensureBucket();
});
afterAll(async () => h.close());
beforeEach(async () => h.reset());

const uploadVersion = (documentId: string, name = 'invoice-001.v2.pdf') =>
  request(h.app).post(`/documents/${documentId}/versions`).attach('file', fixture(name), {
    filename: name,
    contentType: 'application/pdf',
  });

describe('POST /documents', () => {
  it('returns 201 queued immediately, stores the PDF and pushes a job to Redis', async () => {
    const started = Date.now();
    const res = await request(h.app)
      .post('/documents')
      .field('type', 'invoice')
      .attach('file', fixture('invoice-001.pdf'), { filename: 'invoice-001.pdf', contentType: 'application/pdf' });
    const elapsed = Date.now() - started;

    expect(res.status).toBe(201);
    expect(res.headers['x-request-id']).toBeTruthy();
    const body = res.body as DocumentDetailDto;
    expect(body).toMatchObject({ type: 'invoice', title: 'invoice-001', status: 'queued' });
    expect(body.currentVersion).toMatchObject({ number: 1, status: 'queued', values: [], reviewable: false });
    expect(body.versions.map((v) => v.number)).toEqual([1]);
    expect(elapsed).toBeLessThan(2000);

    const versionId = body.currentVersion.id;
    const job = await h.queue.queue.getJob(extractionJobId(versionId, 1));
    expect(job?.data).toEqual({ versionId });

    const row = await h.prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(row.enqueuedAt).not.toBeNull();
    expect(row.storageKey).toBe(`documents/${body.id}/${versionId}.pdf`);
    const head = await h.storage.client.send(new HeadObjectCommand({ Bucket: process.env.S3_BUCKET, Key: row.storageKey }));
    expect(head.ContentLength).toBeGreaterThan(0);
  });

  it('uses the given title when provided', async () => {
    const res = await request(h.app)
      .post('/documents')
      .field('type', 'lease')
      .field('title', '  Main St lease ')
      .attach('file', fixture('lease-excerpt-001.pdf'), { filename: 'lease-excerpt-001.pdf', contentType: 'application/pdf' })
      .expect(201);
    expect(res.body.title).toBe('Main St lease');
  });

  it('rejects a non-PDF body even when declared as application/pdf, storing nothing', async () => {
    const before = await h.storedKeys();
    const res = await request(h.app)
      .post('/documents')
      .field('type', 'invoice')
      .attach('file', Buffer.from('<html>not a pdf</html>'), { filename: 'x.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_file');
    expect(await h.prisma.document.count()).toBe(0);
    expect(await h.storedKeys()).toEqual(before);
  });

  it('rejects real PDF bytes declared with another content type', async () => {
    const res = await request(h.app)
      .post('/documents')
      .field('type', 'invoice')
      .attach('file', fixture('invoice-001.pdf'), { filename: 'invoice.txt', contentType: 'text/plain' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_file');
  });

  it('stops a file over 10 MB mid-stream with 413 and removes what was written', async () => {
    const before = await h.storedKeys();
    // One byte over: the request is still under the Content-Length precheck, so the stream limit has to catch it.
    const big = Buffer.alloc(10 * 1024 * 1024 + 1, 0x20);
    big.write('%PDF-1.7\n', 0, 'latin1');
    const res = await request(h.app)
      .post('/documents')
      .field('type', 'invoice')
      .attach('file', big, { filename: 'big.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('file_too_large');
    expect(await h.prisma.document.count()).toBe(0);
    expect(await h.storedKeys()).toEqual(before);
  });

  it('refuses a request whose declared length is over the limit before reading it', async () => {
    const big = Buffer.alloc(11 * 1024 * 1024, 0x20);
    big.write('%PDF-1.7\n', 0, 'latin1');
    const res = await request(h.app)
      .post('/documents')
      .field('type', 'invoice')
      .attach('file', big, { filename: 'big.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('file_too_large');
  });

  it('requires a file and a valid type, deleting the stored PDF when the fields are invalid', async () => {
    const before = await h.storedKeys();
    const noFile = await request(h.app).post('/documents').field('type', 'invoice');
    expect(noFile.status).toBe(400);
    expect(noFile.body.error.code).toBe('file_required');

    const badType = await request(h.app)
      .post('/documents')
      .field('type', 'receipt')
      .attach('file', fixture('invoice-001.pdf'), { filename: 'invoice-001.pdf', contentType: 'application/pdf' });
    expect(badType.status).toBe(400);
    expect(badType.body.error).toMatchObject({ code: 'validation_error', details: [expect.objectContaining({ path: 'type' })] });
    expect(await h.storedKeys()).toEqual(before);
  });

  it('still returns 201 when Redis is unreachable, leaving the version queued for the reconciler', async () => {
    const deadQueue = createBullQueue({ redisUrl: 'redis://127.0.0.1:1', timeoutMs: 500, logger });
    try {
      const res = await request(h.appWith(deadQueue))
        .post('/documents')
        .field('type', 'invoice')
        .attach('file', fixture('invoice-001.pdf'), { filename: 'invoice-001.pdf', contentType: 'application/pdf' });
      expect(res.status).toBe(201);
      expect(res.body.status).toBe('queued');
      const row = await h.prisma.documentVersion.findUniqueOrThrow({ where: { id: res.body.currentVersion.id } });
      expect(row).toMatchObject({ status: 'queued', enqueuedAt: null });
    } finally {
      await deadQueue.close();
    }
  });
});

describe('reads', () => {
  it('lists documents newest-updated first with current version and progress', async () => {
    const first = await uploadInvoice(h);
    const second = await uploadInvoice(h);
    await simulateExtraction(h.prisma, first.currentVersion.id);

    const res = await request(h.app).get('/documents').expect(200);
    const list = res.body as DocumentSummaryDto[];
    expect(list.map((d) => d.id)).toEqual([first.id, second.id]);
    expect(list[0]).toMatchObject({
      status: 'extracted',
      currentVersion: { number: 1, status: 'extracted' },
      progress: { pending: 5, gaps: 1, total: 5 },
    });
    expect(list[1]?.progress.total).toBe(0);
  });

  it('returns 404 bodies for unknown documents, versions and routes', async () => {
    const doc = await uploadInvoice(h);
    for (const path of ['/documents/nope', `/documents/${doc.id}/versions/9`, '/documents/nope/progress', '/nope']) {
      const res = await request(h.app).get(path);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
    }
    const bad = await request(h.app).get(`/documents/${doc.id}/versions/abc`);
    expect(bad.status).toBe(400);
  });

  it('reports healthy when the database is reachable', async () => {
    await request(h.app).get('/healthz').expect(200, { status: 'ok' });
  });
});

describe('POST /documents/:id/versions', () => {
  it('supersedes an in-flight previous version and queues the new one', async () => {
    const doc = await uploadInvoice(h);
    const v1Id = doc.currentVersion.id;
    await h.prisma.documentVersion.update({
      where: { id: v1Id },
      data: { status: 'extracting', attempts: 1, leaseExpiresAt: new Date(Date.now() + 60_000) },
    });

    const res = await uploadVersion(doc.id);
    expect(res.status).toBe(201);
    const body = res.body as DocumentDetailDto;
    expect(body.currentVersion).toMatchObject({ number: 2, status: 'queued' });
    expect(body.versions.map((v) => [v.number, v.status, v.supersededByVersion])).toEqual([
      [2, 'queued', null],
      [1, 'superseded', 2],
    ]);

    const v1 = await h.prisma.documentVersion.findUniqueOrThrow({ where: { id: v1Id } });
    expect(v1).toMatchObject({ status: 'superseded', leaseExpiresAt: null });
    expect(await h.queue.queue.getJob(extractionJobId(body.currentVersion.id, 1))).toBeDefined();

    const old = await request(h.app).get(`/documents/${doc.id}/versions/1`).expect(200);
    expect(old.body as VersionDetailDto).toMatchObject({ number: 1, status: 'superseded', supersededByVersion: 2, reviewable: false });
  });

  it('leaves an extracted previous version untouched', async () => {
    const doc = await uploadInvoice(h);
    await simulateExtraction(h.prisma, doc.currentVersion.id);
    const res = await uploadVersion(doc.id).expect(201);
    expect(res.body.versions.map((v: { status: string }) => v.status)).toEqual(['queued', 'extracted']);
  });

  it('gives concurrent uploads distinct, consecutive numbers', async () => {
    const doc = await uploadInvoice(h);
    const results = await Promise.all(Array.from({ length: 5 }, () => uploadVersion(doc.id)));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);

    const versions = await h.prisma.documentVersion.findMany({ where: { documentId: doc.id }, orderBy: { number: 'asc' } });
    expect(versions.map((v) => v.number)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(versions.map((v) => v.status)).toEqual(['superseded', 'superseded', 'superseded', 'superseded', 'superseded', 'queued']);
  });

  it('rejects a mismatched type with 409 and an unknown type with 400', async () => {
    const doc = await uploadInvoice(h);
    const before = await h.storedKeys();
    const pdf = fixture('lease-excerpt-001.pdf');
    const mismatch = await request(h.app)
      .post(`/documents/${doc.id}/versions`)
      .field('type', 'lease')
      .attach('file', pdf, { filename: 'l.pdf', contentType: 'application/pdf' });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('type_mismatch');
    expect(await h.storedKeys()).toEqual(before);

    const unknown = await request(h.app)
      .post(`/documents/${doc.id}/versions`)
      .field('type', 'receipt')
      .attach('file', pdf, { filename: 'l.pdf', contentType: 'application/pdf' });
    expect(unknown.status).toBe(400);
    expect(await h.prisma.documentVersion.count({ where: { documentId: doc.id } })).toBe(1);
  });

  it('404s for an unknown document', async () => {
    const res = await uploadVersion('missing');
    expect(res.status).toBe(404);
  });
});

describe('POST /documents/:id/retry', () => {
  it('409s unless the current version failed', async () => {
    const doc = await uploadInvoice(h);
    const res = await request(h.app).post(`/documents/${doc.id}/retry`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('not_retryable');
  });

  it('requeues a failed version, records the retry budget and enqueues the next attempt', async () => {
    const doc = await uploadInvoice(h);
    const versionId = doc.currentVersion.id;
    await h.prisma.documentVersion.update({
      where: { id: versionId },
      data: { status: 'failed', failureReason: 'LLM not configured', attempts: 3 },
    });

    const res = await request(h.app).post(`/documents/${doc.id}/retry`);
    expect(res.status).toBe(202);
    expect(res.body.currentVersion).toMatchObject({ status: 'queued', failureReason: null });

    const row = await h.prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(row).toMatchObject({ status: 'queued', failureReason: null, attempts: 3, attemptsAtLastRetry: 3 });
    expect(await h.queue.queue.getJob(extractionJobId(versionId, 4))).toBeDefined();

    const again = await request(h.app).post(`/documents/${doc.id}/retry`);
    expect(again.status).toBe(409);
  });

  it('only considers the current version', async () => {
    const doc = await uploadInvoice(h);
    await h.prisma.documentVersion.update({ where: { id: doc.currentVersion.id }, data: { status: 'failed' } });
    await uploadVersion(doc.id).expect(201);
    const res = await request(h.app).post(`/documents/${doc.id}/retry`);
    expect(res.status).toBe(409);
  });
});

describe('CORS', () => {
  it('answers a preflight from a page on the API host, and ignores other origins', async () => {
    const ok = await request(h.app)
      .options('/documents')
      .set('Origin', 'http://127.0.0.1:3000')
      .set('Access-Control-Request-Method', 'POST')
      .expect(204);
    expect(ok.headers['access-control-allow-origin']).toBe('http://127.0.0.1:3000');
    expect(ok.headers['access-control-allow-methods']).toContain('POST');

    const foreign = await request(h.app).get('/documents').set('Origin', 'https://evil.example').expect(200);
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
  });
});
