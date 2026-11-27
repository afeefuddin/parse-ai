import { z } from 'zod';
import { DOCUMENT_TYPES, type DocumentType, type FieldType, type NormalizedValue } from './fields.js';

export const VERSION_STATUSES = ['queued', 'extracting', 'extracted', 'failed', 'superseded'] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

/** Mutually exclusive review state of a value (progress bucket). */
export const VALUE_STATES = ['pending', 'approved', 'corrected', 'carried_over'] as const;
export type ValueState = (typeof VALUE_STATES)[number];

/** How a value compares to the same field in the base (previous extracted) version. */
export const CHANGE_KINDS = ['new', 'unchanged', 'changed'] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

// ---------- Requests ----------

export const documentTypeSchema = z.enum(DOCUMENT_TYPES);

/** Multipart text fields of POST /documents (the PDF is the `file` part). */
export const createDocumentFieldsSchema = z.object({
  type: documentTypeSchema,
  title: z.string().trim().min(1).max(200).optional(),
});

export const reviewRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), note: z.string().trim().max(2000).optional() }),
  z.object({
    action: z.literal('correct'),
    value: z.string().trim().min(1).max(2000),
    note: z.string().trim().max(2000).optional(),
  }),
]);
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

// ---------- Responses ----------

export interface Progress {
  pending: number;
  approved: number;
  corrected: number;
  carried_over: number;
  /** Values that are gaps (independent of review state; unreviewed gaps also count as pending). */
  gaps: number;
  total: number;
}

export interface ReviewDto {
  id: string;
  action: 'approved' | 'corrected';
  correctedRaw: string | null;
  correctedNormalized: NormalizedValue | null;
  note: string | null;
  origin: 'manual' | 'carried_over';
  /** When origin = carried_over: the version number the review was carried from. */
  carriedFromVersion: number | null;
  createdAt: string;
}

export interface EvidenceDto {
  quote: string;
  /** Offsets into the version's parsedText (raw, uncollapsed). */
  start: number;
  end: number;
}

export interface PreviousValueDto {
  versionNumber: number;
  valueId: string;
  rawValue: string | null;
  normalizedValue: NormalizedValue | null;
  evidenceQuote: string | null;
  isGap: boolean;
  gapReason: string | null;
  latestReview: ReviewDto | null;
}

export interface ValueDto {
  id: string;
  field: string;
  fieldType: FieldType;
  /** LLM output — never modified by reviews. null when isGap. */
  rawValue: string | null;
  normalizedValue: NormalizedValue | null;
  evidence: EvidenceDto | null;
  isGap: boolean;
  gapReason: string | null;
  state: ValueState;
  /** Latest correction if corrected, else the LLM value (null for an uncorrected gap). */
  effectiveValue: { raw: string; normalized: NormalizedValue } | null;
  latestReview: ReviewDto | null;
  /** All reviews, oldest first. */
  reviews: ReviewDto[];
  changeKind: ChangeKind;
  /** Same field in the base version, when this version was diffed against one. */
  previous: PreviousValueDto | null;
}

export interface VersionSummaryDto {
  id: string;
  number: number;
  status: VersionStatus;
  failureReason: string | null;
  supersededByVersion: number | null;
  createdAt: string;
}

export interface VersionDetailDto extends VersionSummaryDto {
  /** Version this one was diffed against for carry-over (latest extracted older version). */
  baseVersion: number | null;
  /** Parsed PDF text of THIS version; null until parsed. */
  parsedText: string | null;
  /** True only for the latest version when it is extracted. Old versions are read-only. */
  reviewable: boolean;
  values: ValueDto[];
  progress: Progress;
}

export interface DocumentSummaryDto {
  id: string;
  type: DocumentType;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** Status of the current (latest) version. */
  status: VersionStatus;
  currentVersion: VersionSummaryDto;
  progress: Progress;
}

export interface DocumentDetailDto {
  id: string;
  type: DocumentType;
  title: string;
  createdAt: string;
  status: VersionStatus;
  currentVersion: VersionDetailDto;
  /** All versions, newest first. */
  versions: VersionSummaryDto[];
}

export interface ReviewResponseDto {
  value: ValueDto;
  progress: Progress;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

// ---------- Queue (shared by api + worker) ----------

export const EXTRACTION_QUEUE_NAME = 'extraction';
/** BullMQ payload. Deliberately minimal: everything else is read from Postgres. */
export interface ExtractionJobData {
  versionId: string;
}
/** Deterministic job id → BullMQ dedups repeat enqueues of the same attempt. */
export const extractionJobId = (versionId: string, attempt: number) => `${versionId}__${attempt}`;
export const EXTRACTION_JOB_NAME = 'extract';
/**
 * Shared by every producer (API + reconciler). Jobs hold no state worth keeping once handled — Postgres has
 * the outcome — and removing them lets the same jobId be re-added later. BullMQ never retries: the
 * attempt budget lives in Postgres.
 */
export const EXTRACTION_JOB_OPTIONS = { removeOnComplete: true, removeOnFail: true, attempts: 1 } as const;
