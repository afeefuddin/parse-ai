import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { createDocumentFieldsSchema, documentTypeSchema, type DocumentDetailDto } from '@parse/contracts';
import type { AppDeps } from '../app.js';
import { HttpError, notFound } from '../errors.js';
import { multipartFields, parseVersionNumber, validationError } from '../http.js';
import { enqueueExtraction } from '../queue.js';
import { currentVersionOf, loadDocumentDetail, loadDocumentSummaries, loadVersionDetail, loadVersionProgress, lockDocument } from '../queries.js';
import { pdfStorageKey } from '../storage.js';
import { receivePdf, titleFromFilename } from '../upload.js';

export function documentsRouter(deps: AppDeps): Router {
  const { prisma, storage } = deps;
  const router = Router();

  /** Until the version row commits, nothing references the stored PDF: delete it if the request fails first. */
  async function discardOnFailure<T>(storageKey: string, commit: () => Promise<T>): Promise<T> {
    try {
      return await commit();
    } catch (err) {
      await storage.remove(storageKey).catch(() => {});
      throw err;
    }
  }

  async function detailOr404(id: string): Promise<DocumentDetailDto> {
    const detail = await loadDocumentDetail(prisma, id);
    if (!detail) throw notFound('Document');
    return detail;
  }

  router.post('/', async (req, res) => {
    const documentId = randomUUID();
    const versionId = randomUUID();
    const storageKey = pdfStorageKey(documentId, versionId);
    // Bytes first: a committed version must always point at an existing object.
    const pdf = await receivePdf(req, res, storage, storageKey);

    const version = await discardOnFailure(storageKey, async () => {
      const fields = createDocumentFieldsSchema.safeParse(multipartFields(req));
      if (!fields.success) throw validationError(fields.error.issues);
      return prisma.$transaction(async (tx) => {
        await tx.document.create({
          data: { id: documentId, type: fields.data.type, title: fields.data.title ?? titleFromFilename(pdf.originalName) },
        });
        return tx.documentVersion.create({
          data: { id: versionId, documentId, number: 1, status: 'queued', storageKey },
          select: { id: true, attempts: true },
        });
      });
    });
    res.locals.log.info({ documentId, versionId, bytes: pdf.size }, 'document uploaded');

    await enqueueExtraction({ ...deps, logger: res.locals.log }, version);
    res.status(201).json(await detailOr404(documentId));
  });

  router.get('/', async (_req, res) => {
    res.json(await loadDocumentSummaries(prisma));
  });

  router.get('/:id', async (req, res) => {
    res.json(await detailOr404(req.params.id));
  });

  router.get('/:id/versions/:n', async (req, res) => {
    const version = await loadVersionDetail(prisma, req.params.id, parseVersionNumber(req.params.n));
    if (!version) throw notFound('Version');
    res.json(version);
  });

  router.get('/:id/progress', async (req, res) => {
    const current = await currentVersionOf(prisma, req.params.id);
    if (!current) throw notFound('Document');
    res.json(await loadVersionProgress(prisma, current.id));
  });

  router.post('/:id/versions', async (req, res) => {
    const documentId = req.params.id;
    const doc = await prisma.document.findUnique({ where: { id: documentId }, select: { type: true } });
    if (!doc) throw notFound('Document');
    const versionId = randomUUID();
    const storageKey = pdfStorageKey(documentId, versionId);
    await receivePdf(req, res, storage, storageKey);

    const version = await discardOnFailure(storageKey, async () => {
      const { type } = multipartFields(req);
      if (type !== undefined) {
        const parsed = documentTypeSchema.safeParse(type);
        if (!parsed.success) throw validationError(parsed.error.issues.map((i) => ({ ...i, path: ['type', ...i.path] })));
        if (parsed.data !== doc.type) {
          throw new HttpError(409, 'type_mismatch', `New version type "${parsed.data}" does not match document type "${doc.type}"`);
        }
      }
      return prisma.$transaction(async (tx) => {
        if (!(await lockDocument(tx, documentId))) throw notFound('Document');
        // Under the lock, so concurrent uploads see each other's committed numbers.
        const { _max } = await tx.documentVersion.aggregate({ where: { documentId }, _max: { number: true } });
        const number = (_max?.number ?? 0) + 1;
        const created = await tx.documentVersion.create({
          data: { id: versionId, documentId, number, status: 'queued', storageKey },
          select: { id: true, attempts: true, number: true },
        });
        // Workers re-check status when committing, so in-flight work on these is discarded.
        const superseded = await tx.documentVersion.updateMany({
          where: { documentId, number: { lt: number }, status: { in: ['queued', 'extracting'] } },
          data: { status: 'superseded', leaseExpiresAt: null },
        });
        await tx.document.update({ where: { id: documentId }, data: { updatedAt: new Date() } });
        return { ...created, supersededCount: superseded.count };
      });
    });
    res.locals.log.info({ documentId, versionId, number: version.number, superseded: version.supersededCount }, 'version uploaded');

    await enqueueExtraction({ ...deps, logger: res.locals.log }, version);
    res.status(201).json(await detailOr404(documentId));
  });

  router.post('/:id/retry', async (req, res) => {
    const documentId = req.params.id;
    const version = await prisma.$transaction(async (tx) => {
      if (!(await lockDocument(tx, documentId))) throw notFound('Document');
      const current = await currentVersionOf(tx, documentId);
      if (!current) throw notFound('Document');
      if (current.status !== 'failed') {
        throw new HttpError(409, 'not_retryable', `Only a failed version can be retried (current version is ${current.status})`);
      }
      await tx.documentVersion.update({
        where: { id: current.id },
        data: { status: 'queued', failureReason: null, leaseExpiresAt: null, attemptsAtLastRetry: current.attempts },
      });
      return current;
    });
    res.locals.log.info({ documentId, versionId: version.id }, 'retry requested');

    await enqueueExtraction({ ...deps, logger: res.locals.log }, version);
    res.status(202).json(await detailOr404(documentId));
  });

  return router;
}
