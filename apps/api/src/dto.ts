/**
 * Pure mapping from loaded rows to the HTTP DTOs in @parse/contracts.
 * Row types are structural so Prisma payloads (which carry extra columns) satisfy them.
 */
import {
  FIELDS,
  type DocumentType,
  type FieldType,
  type NormalizedValue,
  type PreviousValueDto,
  type Progress,
  type ReviewDto,
  type ValueDto,
  type ValueState,
  type VersionDetailDto,
  type VersionStatus,
  type VersionSummaryDto,
} from '@parse/contracts';

interface Ordered {
  id: string;
  /** Database insertion order; unique, so there are no ties. */
  seq: number;
}

export interface ReviewStateRow extends Ordered {
  action: 'approved' | 'corrected';
  origin: 'manual' | 'carried_over';
}

export interface ReviewRow extends ReviewStateRow {
  correctedRaw: string | null;
  correctedNormalized: unknown;
  note: string | null;
  createdAt: Date;
  carriedFrom: { value: { version: { number: number } } } | null;
}

export interface ProgressRow {
  isGap: boolean;
  reviews: ReviewStateRow[];
}

export interface ValueRow {
  id: string;
  field: string;
  fieldType: string;
  rawValue: string | null;
  normalizedValue: unknown;
  evidenceQuote: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  isGap: boolean;
  gapReason: string | null;
  changeKind: 'new' | 'unchanged' | 'changed';
  reviews: ReviewRow[];
  previousValue: {
    id: string;
    rawValue: string | null;
    normalizedValue: unknown;
    evidenceQuote: string | null;
    isGap: boolean;
    gapReason: string | null;
    version: { number: number };
    reviews: ReviewRow[];
  } | null;
}

export interface VersionSummaryRow {
  id: string;
  number: number;
  status: VersionStatus;
  failureReason: string | null;
  createdAt: Date;
}

export interface VersionDetailRow extends VersionSummaryRow {
  parsedText: string | null;
  baseVersion: { number: number } | null;
  values: ValueRow[];
}

const compareOrdered = (a: Ordered, b: Ordered) => a.seq - b.seq;

/** Reviews are append-only; the last one inserted wins. */
export function latestReview<T extends Ordered>(reviews: readonly T[]): T | null {
  let latest: T | null = null;
  for (const r of reviews) if (!latest || compareOrdered(r, latest) > 0) latest = r;
  return latest;
}

export function valueState(reviews: readonly ReviewStateRow[]): ValueState {
  const latest = latestReview(reviews);
  if (!latest) return 'pending';
  if (latest.origin === 'carried_over') return 'carried_over';
  return latest.action;
}

// Json columns are written only by this system (normalizeValue output), so the cast is a trusted boundary.
const asNormalized = (v: unknown) => (v ?? null) as NormalizedValue | null;

export function toReviewDto(r: ReviewRow): ReviewDto {
  return {
    id: r.id,
    action: r.action,
    correctedRaw: r.correctedRaw,
    correctedNormalized: asNormalized(r.correctedNormalized),
    note: r.note,
    origin: r.origin,
    carriedFromVersion: r.origin === 'carried_over' ? (r.carriedFrom?.value.version.number ?? null) : null,
    createdAt: r.createdAt.toISOString(),
  };
}

function effectiveValue(v: ValueRow, latest: ReviewRow | null): ValueDto['effectiveValue'] {
  if (latest?.action === 'corrected' && latest.correctedRaw !== null && latest.correctedNormalized != null) {
    return { raw: latest.correctedRaw, normalized: asNormalized(latest.correctedNormalized) as NormalizedValue };
  }
  if (v.isGap || v.rawValue === null || v.normalizedValue == null) return null;
  return { raw: v.rawValue, normalized: asNormalized(v.normalizedValue) as NormalizedValue };
}

function toPreviousDto(p: NonNullable<ValueRow['previousValue']>): PreviousValueDto {
  const latest = latestReview(p.reviews);
  return {
    versionNumber: p.version.number,
    valueId: p.id,
    rawValue: p.rawValue,
    normalizedValue: asNormalized(p.normalizedValue),
    evidenceQuote: p.evidenceQuote,
    isGap: p.isGap,
    gapReason: p.gapReason,
    latestReview: latest ? toReviewDto(latest) : null,
  };
}

export function toValueDto(v: ValueRow): ValueDto {
  const latest = latestReview(v.reviews);
  const evidence =
    v.evidenceQuote !== null && v.evidenceStart !== null && v.evidenceEnd !== null
      ? { quote: v.evidenceQuote, start: v.evidenceStart, end: v.evidenceEnd }
      : null;
  return {
    id: v.id,
    field: v.field,
    fieldType: v.fieldType as FieldType,
    rawValue: v.rawValue,
    normalizedValue: asNormalized(v.normalizedValue),
    evidence,
    isGap: v.isGap,
    gapReason: v.gapReason,
    state: valueState(v.reviews),
    effectiveValue: effectiveValue(v, latest),
    latestReview: latest ? toReviewDto(latest) : null,
    reviews: [...v.reviews].sort(compareOrdered).map(toReviewDto),
    changeKind: v.changeKind,
    previous: v.previousValue ? toPreviousDto(v.previousValue) : null,
  };
}

export function computeProgress(values: readonly ProgressRow[]): Progress {
  const progress: Progress = { pending: 0, approved: 0, corrected: 0, carried_over: 0, gaps: 0, total: values.length };
  for (const v of values) {
    progress[valueState(v.reviews)] += 1;
    if (v.isGap) progress.gaps += 1;
  }
  return progress;
}

export function toVersionSummaryDto(v: VersionSummaryRow): VersionSummaryDto {
  return {
    id: v.id,
    number: v.number,
    status: v.status,
    failureReason: v.failureReason,
    // Only the newest version is ever in flight, so a superseded version N was always replaced by N+1.
    supersededByVersion: v.status === 'superseded' ? v.number + 1 : null,
    createdAt: v.createdAt.toISOString(),
  };
}

export function toVersionDetailDto(v: VersionDetailRow, docType: DocumentType, isCurrent: boolean): VersionDetailDto {
  const order = new Map(FIELDS[docType].map((f, i) => [f.field, i]));
  const rank = (field: string) => order.get(field) ?? Number.MAX_SAFE_INTEGER;
  const values = [...v.values].sort((a, b) => rank(a.field) - rank(b.field) || a.field.localeCompare(b.field));
  return {
    ...toVersionSummaryDto(v),
    baseVersion: v.baseVersion?.number ?? null,
    parsedText: v.parsedText,
    reviewable: isCurrent && v.status === 'extracted',
    values: values.map(toValueDto),
    progress: computeProgress(v.values),
  };
}
