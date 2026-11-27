/** Read models. Each loader fetches a whole DTO with a fixed number of queries (no per-value round trips). */
import type { DocumentDetailDto, DocumentSummaryDto, Progress, VersionDetailDto } from '@parse/contracts';
import type { Prisma, PrismaClient } from '@parse/db';
import { computeProgress, toVersionDetailDto, toVersionSummaryDto } from './dto.js';

type Db = PrismaClient | Prisma.TransactionClient;

const reviewInclude = {
  carriedFrom: { select: { value: { select: { version: { select: { number: true } } } } } },
} satisfies Prisma.ReviewInclude;

const versionDetailInclude = {
  supersededBy: { select: { number: true } },
  baseVersion: { select: { number: true } },
  values: {
    include: {
      reviews: { include: reviewInclude },
      previousValue: { include: { version: { select: { number: true } }, reviews: { include: reviewInclude } } },
    },
  },
} satisfies Prisma.DocumentVersionInclude;

const versionSummarySelect = {
  id: true,
  number: true,
  status: true,
  failureReason: true,
  createdAt: true,
  updatedAt: true,
  attempts: true,
  supersededBy: { select: { number: true } },
} satisfies Prisma.DocumentVersionSelect;

const progressValuesSelect = {
  isGap: true,
  reviews: { select: { id: true, createdAt: true, action: true, origin: true } },
} satisfies Prisma.ExtractedValueSelect;

/** The current version is the highest-numbered one; every document has at least version 1. */
export async function currentVersionOf(db: Db, documentId: string) {
  return db.documentVersion.findFirst({
    where: { documentId },
    orderBy: { number: 'desc' },
    select: versionSummarySelect,
  });
}

export async function loadDocumentDetail(db: Db, documentId: string): Promise<DocumentDetailDto | null> {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    include: { versions: { orderBy: { number: 'desc' }, select: versionSummarySelect } },
  });
  const current = doc?.versions[0];
  if (!doc || !current) return null;
  const currentDetail = await db.documentVersion.findUniqueOrThrow({
    where: { id: current.id },
    include: versionDetailInclude,
  });
  return {
    id: doc.id,
    type: doc.type,
    title: doc.title,
    createdAt: doc.createdAt.toISOString(),
    status: current.status,
    currentVersion: toVersionDetailDto(currentDetail, doc.type, true),
    versions: doc.versions.map(toVersionSummaryDto),
  };
}

export async function loadVersionDetail(db: Db, documentId: string, number: number): Promise<VersionDetailDto | null> {
  const [doc, version] = await Promise.all([
    db.document.findUnique({
      where: { id: documentId },
      select: { type: true, versions: { orderBy: { number: 'desc' }, take: 1, select: { number: true } } },
    }),
    db.documentVersion.findUnique({
      where: { documentId_number: { documentId, number } },
      include: versionDetailInclude,
    }),
  ]);
  if (!doc || !version) return null;
  return toVersionDetailDto(version, doc.type, doc.versions[0]?.number === version.number);
}

export async function loadDocumentSummaries(db: Db): Promise<DocumentSummaryDto[]> {
  const docs = await db.document.findMany({
    include: {
      versions: {
        orderBy: { number: 'desc' },
        take: 1,
        select: { ...versionSummarySelect, values: { select: progressValuesSelect } },
      },
    },
  });
  const summaries: DocumentSummaryDto[] = [];
  for (const doc of docs) {
    const current = doc.versions[0];
    if (!current) continue;
    // Status changes live on the version row, so "updated" is whichever of the two moved last.
    const updatedAt = current.updatedAt > doc.updatedAt ? current.updatedAt : doc.updatedAt;
    summaries.push({
      id: doc.id,
      type: doc.type,
      title: doc.title,
      createdAt: doc.createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
      status: current.status,
      currentVersion: toVersionSummaryDto(current),
      progress: computeProgress(current.values),
    });
  }
  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

export async function loadVersionProgress(db: Db, versionId: string): Promise<Progress> {
  const values = await db.extractedValue.findMany({ where: { versionId }, select: progressValuesSelect });
  return computeProgress(values);
}

/** Serializes writers on one document (new versions, retries, reviews) for the rest of the transaction. */
export async function lockDocument(tx: Prisma.TransactionClient, documentId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM documents WHERE id = ${documentId} FOR UPDATE`;
  return rows.length > 0;
}
