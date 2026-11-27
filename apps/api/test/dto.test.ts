import { describe, expect, it } from 'vitest';
import {
  computeProgress,
  latestReview,
  toValueDto,
  toVersionDetailDto,
  valueState,
  type ReviewRow,
  type ValueRow,
  type VersionDetailRow,
} from '../src/dto.js';

const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));

function review(overrides: Partial<ReviewRow> = {}): ReviewRow {
  return {
    id: 'r1',
    action: 'approved',
    correctedRaw: null,
    correctedNormalized: null,
    note: null,
    origin: 'manual',
    createdAt: t(1),
    seq: 1,
    carriedFrom: null,
    ...overrides,
  };
}

function value(overrides: Partial<ValueRow> = {}): ValueRow {
  return {
    id: 'v1',
    field: 'total_amount',
    fieldType: 'money',
    rawValue: '$5,230.29',
    normalizedValue: { amount: '5230.29', currency: 'USD' },
    evidenceQuote: 'Total Due: $5,230.29',
    evidenceStart: 10,
    evidenceEnd: 30,
    isGap: false,
    gapReason: null,
    changeKind: 'new',
    reviews: [],
    previousValue: null,
    ...overrides,
  };
}

const gap = (overrides: Partial<ValueRow> = {}) =>
  value({
    field: 'median_household_income',
    rawValue: null,
    normalizedValue: null,
    evidenceQuote: null,
    evidenceStart: null,
    evidenceEnd: null,
    isGap: true,
    gapReason: 'not stated in document',
    ...overrides,
  });

describe('latestReview', () => {
  it('returns null when there are no reviews', () => {
    expect(latestReview([])).toBeNull();
  });

  it('picks the last inserted (highest seq) regardless of array order', () => {
    const newer = review({ id: 'a', seq: 5 });
    expect(latestReview([newer, review({ id: 'b', seq: 2 })])).toBe(newer);
  });

  it('ignores createdAt: a later insert wins even with an earlier timestamp', () => {
    // now() is the transaction start, so a review committed second can carry the older timestamp.
    const winner = review({ id: 'a', seq: 2, createdAt: t(1) });
    expect(latestReview([review({ id: 'b', seq: 1, createdAt: t(9) }), winner])).toBe(winner);
  });
});

describe('valueState', () => {
  it('is pending with no reviews', () => {
    expect(valueState([])).toBe('pending');
  });

  it('is carried_over when the latest review was carried over, even if it is a correction', () => {
    expect(valueState([review({ origin: 'carried_over', action: 'corrected' })])).toBe('carried_over');
  });

  it('follows the latest manual action', () => {
    const reviews = [
      review({ id: 'a', action: 'approved', seq: 1 }),
      review({ id: 'b', action: 'corrected', seq: 2 }),
    ];
    expect(valueState(reviews)).toBe('corrected');
  });

  it('a manual review after a carried-over one takes precedence', () => {
    const reviews = [
      review({ id: 'a', origin: 'carried_over', seq: 1 }),
      review({ id: 'b', action: 'approved', seq: 2 }),
    ];
    expect(valueState(reviews)).toBe('approved');
  });
});

describe('toValueDto', () => {
  it('maps an unreviewed value: pending, LLM value effective, evidence offsets', () => {
    const dto = toValueDto(value());
    expect(dto.state).toBe('pending');
    expect(dto.effectiveValue).toEqual({ raw: '$5,230.29', normalized: { amount: '5230.29', currency: 'USD' } });
    expect(dto.evidence).toEqual({ quote: 'Total Due: $5,230.29', start: 10, end: 30 });
    expect(dto.latestReview).toBeNull();
    expect(dto.reviews).toEqual([]);
    expect(dto.previous).toBeNull();
  });

  it('uses the latest correction as the effective value and lists reviews oldest first', () => {
    const dto = toValueDto(
      value({
        reviews: [
          review({
            id: 'b',
            action: 'corrected',
            correctedRaw: '$5,300.00',
            correctedNormalized: { amount: '5300.00', currency: 'USD' },
            createdAt: t(2),
            seq: 2,
          }),
          review({ id: 'a', seq: 1 }),
        ],
      }),
    );
    expect(dto.state).toBe('corrected');
    expect(dto.effectiveValue).toEqual({ raw: '$5,300.00', normalized: { amount: '5300.00', currency: 'USD' } });
    expect(dto.reviews.map((r) => r.id)).toEqual(['a', 'b']);
    expect(dto.latestReview?.id).toBe('b');
    expect(dto.rawValue).toBe('$5,230.29');
  });

  it('an uncorrected gap has no effective value and no evidence', () => {
    const dto = toValueDto(gap());
    expect(dto.effectiveValue).toBeNull();
    expect(dto.evidence).toBeNull();
    expect(dto.isGap).toBe(true);
    expect(dto.gapReason).toBe('not stated in document');
  });

  it('an approved gap stays without an effective value (confirmed absent)', () => {
    const dto = toValueDto(gap({ reviews: [review()] }));
    expect(dto.state).toBe('approved');
    expect(dto.effectiveValue).toBeNull();
  });

  it('a corrected gap is filled by the correction', () => {
    const dto = toValueDto(
      gap({ reviews: [review({ action: 'corrected', correctedRaw: '$80,000', correctedNormalized: { amount: '80000', currency: 'USD' } })] }),
    );
    expect(dto.effectiveValue).toEqual({ raw: '$80,000', normalized: { amount: '80000', currency: 'USD' } });
  });

  it('reports the source version of a carried-over review', () => {
    const dto = toValueDto(
      value({ reviews: [review({ origin: 'carried_over', carriedFrom: { value: { version: { number: 1 } } } })] }),
    );
    expect(dto.state).toBe('carried_over');
    expect(dto.latestReview?.carriedFromVersion).toBe(1);
    expect(dto.latestReview?.createdAt).toBe(t(1).toISOString());
  });

  it('includes the previous value with its version number and latest review', () => {
    const dto = toValueDto(
      value({
        changeKind: 'changed',
        previousValue: {
          id: 'prev',
          rawValue: '$5,000.00',
          normalizedValue: { amount: '5000.00', currency: 'USD' },
          evidenceQuote: 'Total Due: $5,000.00',
          isGap: false,
          gapReason: null,
          version: { number: 1 },
          reviews: [review({ id: 'old', note: 'looks right' })],
        },
      }),
    );
    expect(dto.changeKind).toBe('changed');
    expect(dto.previous).toEqual({
      versionNumber: 1,
      valueId: 'prev',
      rawValue: '$5,000.00',
      normalizedValue: { amount: '5000.00', currency: 'USD' },
      evidenceQuote: 'Total Due: $5,000.00',
      isGap: false,
      gapReason: null,
      latestReview: expect.objectContaining({ id: 'old', note: 'looks right', carriedFromVersion: null }),
    });
  });
});

describe('computeProgress', () => {
  it('counts exclusive buckets plus gaps, and buckets sum to total', () => {
    const progress = computeProgress([
      value({ id: '1' }),
      gap({ id: '2' }),
      value({ id: '3', reviews: [review()] }),
      value({ id: '4', reviews: [review({ action: 'corrected', correctedRaw: 'x', correctedNormalized: 'x' })] }),
      value({ id: '5', reviews: [review({ origin: 'carried_over' })] }),
      gap({ id: '6', reviews: [review()] }),
    ]);
    expect(progress).toEqual({ pending: 2, approved: 2, corrected: 1, carried_over: 1, gaps: 2, total: 6 });
  });

  it('is all zeros for a version without values', () => {
    expect(computeProgress([])).toEqual({ pending: 0, approved: 0, corrected: 0, carried_over: 0, gaps: 0, total: 0 });
  });
});

describe('toVersionDetailDto', () => {
  function version(overrides: Partial<VersionDetailRow> = {}): VersionDetailRow {
    return {
      id: 'ver2',
      number: 2,
      status: 'extracted',
      failureReason: null,
      createdAt: t(0),
      parsedText: 'text',
      supersededBy: null,
      baseVersion: { number: 1 },
      values: [value({ id: 'b', field: 'total_amount' }), value({ id: 'a', field: 'invoice_number', fieldType: 'string' })],
      ...overrides,
    };
  }

  it('is reviewable only when current and extracted', () => {
    expect(toVersionDetailDto(version(), 'invoice', true).reviewable).toBe(true);
    expect(toVersionDetailDto(version(), 'invoice', false).reviewable).toBe(false);
    expect(toVersionDetailDto(version({ status: 'extracting' }), 'invoice', true).reviewable).toBe(false);
  });

  it('orders values by the field definition order of the document type', () => {
    const dto = toVersionDetailDto(version(), 'invoice', true);
    expect(dto.values.map((v) => v.field)).toEqual(['invoice_number', 'total_amount']);
  });

  it('maps version links to numbers', () => {
    const dto = toVersionDetailDto(version({ status: 'superseded', supersededBy: { number: 3 } }), 'invoice', false);
    expect(dto.supersededByVersion).toBe(3);
    expect(dto.baseVersion).toBe(1);
    expect(dto.createdAt).toBe(t(0).toISOString());
    expect(dto.progress.total).toBe(2);
  });
});
