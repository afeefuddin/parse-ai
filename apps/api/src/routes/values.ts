import { Router } from 'express';
import { reviewRequestSchema, type FieldType, type ReviewResponseDto } from '@parse/contracts';
import type { Prisma } from '@parse/db';
import { normalizeValue } from '@parse/extraction';
import type { AppDeps } from '../app.js';
import { HttpError, notFound } from '../errors.js';
import { loadVersionDetail, lockDocument } from '../queries.js';

export function valuesRouter({ prisma }: AppDeps): Router {
  const router = Router();

  router.post('/:id/review', async (req, res) => {
    const parsed = reviewRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HttpError(
        400,
        'validation_error',
        'Request validation failed',
        parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
      );
    }
    const body = parsed.data;

    const value = await prisma.extractedValue.findUnique({
      where: { id: req.params.id },
      select: { id: true, fieldType: true, version: { select: { id: true, number: true, documentId: true } } },
    });
    if (!value) throw notFound('Value');

    let review: Prisma.ReviewUncheckedCreateInput;
    if (body.action === 'approve') {
      review = { valueId: value.id, action: 'approved', origin: 'manual', note: body.note ?? null };
    } else {
      const normalized = normalizeValue(value.fieldType as FieldType, body.value);
      if (!normalized.ok) {
        throw new HttpError(400, 'invalid_correction', `Cannot use "${body.value}" as a ${value.fieldType}: ${normalized.reason}`, {
          reason: normalized.reason,
        });
      }
      review = {
        valueId: value.id,
        action: 'corrected',
        origin: 'manual',
        correctedRaw: body.value,
        correctedNormalized: normalized.value as Prisma.InputJsonValue,
        note: body.note ?? null,
      };
    }

    const { documentId, number } = value.version;
    await prisma.$transaction(async (tx) => {
      // The lock keeps a concurrent new-version upload from slipping in between the check and the insert.
      await lockDocument(tx, documentId);
      const [latest, own] = await Promise.all([
        tx.documentVersion.findFirst({ where: { documentId }, orderBy: { number: 'desc' }, select: { number: true } }),
        tx.documentVersion.findUniqueOrThrow({ where: { id: value.version.id }, select: { status: true } }),
      ]);
      if (latest?.number !== number || own.status !== 'extracted') {
        throw new HttpError(
          409,
          'version_not_reviewable',
          'Only values of the current, extracted version can be reviewed; older versions are read-only',
        );
      }
      await tx.review.create({ data: review });
    });

    const version = await loadVersionDetail(prisma, documentId, number);
    const dto = version?.values.find((v) => v.id === value.id);
    if (!version || !dto) throw notFound('Value');
    const response: ReviewResponseDto = { value: dto, progress: version.progress };
    res.status(201).json(response);
  });

  return router;
}
