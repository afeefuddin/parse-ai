import type {
  DocumentType,
  FieldType,
  Money,
  NormalizedValue,
  PreviousValueDto,
  Progress,
  ValueDto,
  VersionStatus,
} from '@parse/contracts';

const LOCALE = 'en-US';

// ---------- Labels ----------

const FIELD_LABEL_OVERRIDES: Record<string, string> = {
  average_rent_1br: 'Average rent (1 BR)',
  year_over_year_rent_growth: 'Year-over-year rent growth',
  term_months: 'Term (months)',
};

export function humanizeField(field: string): string {
  const override = FIELD_LABEL_OVERRIDES[field];
  if (override) return override;
  const words = field.split('_').filter(Boolean).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  string: 'Text',
  date: 'Date',
  money: 'Amount',
  number: 'Number',
  percent: 'Percent',
};

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  invoice: 'Invoice',
  lease: 'Lease',
  market_report: 'Market report',
};

export const STATUS_LABELS: Record<VersionStatus, string> = {
  queued: 'Queued',
  extracting: 'Extracting',
  extracted: 'Extracted',
  failed: 'Failed',
  superseded: 'Superseded',
};

export function isInFlight(status: VersionStatus): boolean {
  return status === 'queued' || status === 'extracting';
}

// ---------- Normalized values ----------

export function isMoney(value: unknown): value is Money {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Money).amount === 'string' &&
    typeof (value as Money).currency === 'string'
  );
}

export function formatMoney(money: Money): string {
  const decimals = money.amount.split('.')[1]?.length ?? 0;
  try {
    const currencyDigits = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: money.currency })
      .resolvedOptions().maximumFractionDigits ?? 2;
    // Never round an audited amount: show every decimal the document had.
    return new Intl.NumberFormat(LOCALE, {
      style: 'currency',
      currency: money.currency,
      maximumFractionDigits: Math.max(decimals, currencyDigits),
    }).format(money.amount as `${number}`);
  } catch {
    return `${money.amount} ${money.currency}`;
  }
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function formatDate(iso: string): string {
  if (!ISO_DATE.test(iso)) return iso;
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  // UTC keeps a calendar date from shifting a day in negative-offset time zones.
  return new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

export function formatPercent(value: number): string {
  return `${new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 4 }).format(value)}%`;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 6 }).format(value);
}

export function formatNormalized(type: FieldType, value: NormalizedValue | null): string | null {
  if (value === null) return null;
  if (isMoney(value)) return formatMoney(value);
  if (typeof value === 'number') return type === 'percent' ? formatPercent(value) : formatNumber(value);
  return type === 'date' ? formatDate(value) : value;
}

/** What the reviewer currently signs off on: the correction if any, else the LLM value. */
export function effectiveDisplay(value: ValueDto): string | null {
  if (!value.effectiveValue) return null;
  return formatNormalized(value.fieldType, value.effectiveValue.normalized) ?? value.effectiveValue.raw;
}

/** The LLM's own output, untouched by reviews. */
export function extractedDisplay(value: ValueDto): string | null {
  if (value.isGap) return null;
  return formatNormalized(value.fieldType, value.normalizedValue) ?? value.rawValue;
}

/** The previous version's effective value (its correction wins over its LLM value). */
export function previousDisplay(previous: PreviousValueDto, type: FieldType): string | null {
  const review = previous.latestReview;
  if (review?.action === 'corrected') {
    return formatNormalized(type, review.correctedNormalized) ?? review.correctedRaw;
  }
  if (previous.isGap) return null;
  return formatNormalized(type, previous.normalizedValue) ?? previous.rawValue;
}

// ---------- Ordering ----------

export type ValueSectionKey = 'needs_review' | 'carried_over' | 'reviewed';

export interface ValueSection {
  key: ValueSectionKey;
  title: string;
  values: ValueDto[];
}

/** Within "Needs review": changed values first (they broke a prior sign-off), then gaps, then the rest. */
function pendingRank(value: ValueDto): number {
  if (value.changeKind === 'changed') return 0;
  if (value.isGap) return 1;
  return 2;
}

/** Groups values by what they need from the reviewer, keeping field order inside each group. */
export function groupValues(values: readonly ValueDto[]): ValueSection[] {
  const needsReview = values
    .filter((v) => v.state === 'pending')
    .map((v, index) => ({ v, index }))
    .sort((a, b) => pendingRank(a.v) - pendingRank(b.v) || a.index - b.index)
    .map(({ v }) => v);
  const sections: ValueSection[] = [
    { key: 'needs_review', title: 'Needs review', values: needsReview },
    { key: 'carried_over', title: 'Carried over', values: values.filter((v) => v.state === 'carried_over') },
    {
      key: 'reviewed',
      title: 'Reviewed',
      values: values.filter((v) => v.state === 'approved' || v.state === 'corrected'),
    },
  ];
  return sections.filter((s) => s.values.length > 0);
}

export function orderValues(values: readonly ValueDto[]): ValueDto[] {
  return groupValues(values).flatMap((s) => s.values);
}

// ---------- Summaries ----------

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The one line a reviewer reads first, e.g. "2 values need review, 1 missing · 3 carried over". */
export function attentionSummary(progress: Progress, pendingGaps = 0): string {
  if (progress.total === 0) return 'No values extracted yet';
  const parts: string[] = [];
  if (progress.pending > 0) {
    const missing = pendingGaps > 0 ? `, ${pendingGaps} missing` : '';
    parts.push(`${plural(progress.pending, 'value needs', 'values need')} review${missing}`);
  } else {
    parts.push(progress.total === 1 ? 'The only value is reviewed' : `All ${progress.total} values reviewed`);
  }
  if (progress.carried_over > 0) parts.push(`${progress.carried_over} carried over`);
  return parts.join(' · ');
}

export function needsReviewLabel(pending: number): string {
  return pending === 0 ? 'Nothing to review' : `${pending} need${pending === 1 ? 's' : ''} review`;
}

// ---------- Evidence highlighting ----------

export interface HighlightRange {
  id: string;
  start: number;
  end: number;
}

export interface TextSegment {
  text: string;
  start: number;
  /** Ids of every range covering this segment (quotes can overlap). */
  ids: string[];
}

/** Splits text at every range edge so overlapping quotes can each be marked independently. */
export function splitHighlights(text: string, ranges: readonly HighlightRange[]): TextSegment[] {
  if (text.length === 0) return [];
  const valid = ranges
    .map((r) => ({ id: r.id, start: Math.max(0, r.start), end: Math.min(text.length, r.end) }))
    .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start);
  const edges = [...new Set([0, text.length, ...valid.flatMap((r) => [r.start, r.end])])].sort((a, b) => a - b);
  const segments: TextSegment[] = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const start = edges[i]!;
    const end = edges[i + 1]!;
    const ids = valid.filter((r) => r.start <= start && r.end >= end).map((r) => r.id);
    segments.push({ text: text.slice(start, end), start, ids });
  }
  return segments;
}

// ---------- Time ----------

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
];

export function formatRelativeTime(iso: string, now: number): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const seconds = Math.round((then - now) / 1000);
  if (Math.abs(seconds) < 45) return 'just now';
  if (Math.abs(seconds) >= 7 * 86_400) return formatTimestamp(iso);
  const rtf = new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto' });
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit);
  }
  return rtf.format(seconds, 'second');
}

export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}
