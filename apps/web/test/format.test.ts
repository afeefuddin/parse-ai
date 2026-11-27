import { describe, expect, it } from 'vitest';
import type { Progress, ValueDto } from '@parse/contracts';
import {
  reviewedSummary,
  formatDate,
  formatMoney,
  formatNormalized,
  formatRelativeTime,
  groupValues,
  humanizeField,
  orderValues,
  previousDisplay,
  splitHighlights,
} from '../lib/format';

function value(overrides: Partial<ValueDto> & Pick<ValueDto, 'id'>): ValueDto {
  return {
    field: overrides.id,
    fieldType: 'string',
    rawValue: 'x',
    normalizedValue: 'x',
    evidence: null,
    isGap: false,
    gapReason: null,
    state: 'pending',
    effectiveValue: { raw: 'x', normalized: 'x' },
    latestReview: null,
    reviews: [],
    changeKind: 'new',
    previous: null,
    ...overrides,
  };
}

const progress = (p: Partial<Progress>): Progress => ({
  pending: 0,
  approved: 0,
  corrected: 0,
  carried_over: 0,
  gaps: 0,
  total: 0,
  ...p,
});

describe('humanizeField', () => {
  it('turns snake_case into a sentence-case label', () => {
    expect(humanizeField('total_amount')).toBe('Total amount');
    expect(humanizeField('invoice_number')).toBe('Invoice number');
  });
  it('uses overrides for awkward names', () => {
    expect(humanizeField('average_rent_1br')).toBe('Average rent (1 BR)');
  });
});

describe('formatNormalized', () => {
  it('formats money from its decimal string without rounding', () => {
    expect(formatMoney({ amount: '5230.29', currency: 'USD' })).toBe('$5,230.29');
    expect(formatMoney({ amount: '1200', currency: 'USD' })).toBe('$1,200.00');
    expect(formatMoney({ amount: '0.125', currency: 'USD' })).toBe('$0.125');
    expect(formatMoney({ amount: '9007199254740993.01', currency: 'USD' })).toBe(
      '$9,007,199,254,740,993.01',
    );
  });
  it('falls back to amount + code for an unknown currency', () => {
    expect(formatMoney({ amount: '12.5', currency: 'NOT-A-CODE' })).toBe('12.5 NOT-A-CODE');
  });
  it('formats ISO dates readably without time-zone drift', () => {
    expect(formatDate('2025-09-14')).toBe('Sep 14, 2025');
    expect(formatDate('2025-01-01')).toBe('Jan 1, 2025');
    expect(formatDate('next tuesday')).toBe('next tuesday');
  });
  it('formats percent and numbers', () => {
    expect(formatNormalized('percent', 4.2)).toBe('4.2%');
    expect(formatNormalized('percent', -0.75)).toBe('-0.75%');
    expect(formatNormalized('number', 12)).toBe('12');
    expect(formatNormalized('number', 1234567)).toBe('1,234,567');
  });
  it('passes strings through and keeps null as null', () => {
    expect(formatNormalized('string', 'INV-2025-0042')).toBe('INV-2025-0042');
    expect(formatNormalized('date', null)).toBeNull();
  });
});

describe('previousDisplay', () => {
  const base = {
    versionNumber: 1,
    valueId: 'p',
    rawValue: '$5,230.29',
    normalizedValue: { amount: '5230.29', currency: 'USD' },
    evidenceQuote: 'Total: $5,230.29',
    isGap: false,
    gapReason: null,
    latestReview: null,
  };
  it('prefers the previous correction over the previous LLM value', () => {
    expect(
      previousDisplay(
        {
          ...base,
          latestReview: {
            id: 'r',
            action: 'corrected',
            correctedRaw: '5300',
            correctedNormalized: { amount: '5300', currency: 'USD' },
            note: null,
            origin: 'manual',
            carriedFromVersion: null,
            createdAt: '2026-01-01T00:00:00Z',
          },
        },
        'money',
      ),
    ).toBe('$5,300.00');
  });
  it('returns null for a previous gap', () => {
    expect(
      previousDisplay({ ...base, isGap: true, normalizedValue: null, rawValue: null }, 'money'),
    ).toBeNull();
  });
});

describe('groupValues', () => {
  const values = [
    value({ id: 'approved', state: 'approved' }),
    value({ id: 'new', state: 'pending' }),
    value({ id: 'carried', state: 'carried_over', changeKind: 'unchanged' }),
    value({ id: 'gap', state: 'pending', isGap: true, effectiveValue: null }),
    value({ id: 'corrected', state: 'corrected' }),
    value({ id: 'changed', state: 'pending', changeKind: 'changed' }),
    value({ id: 'new2', state: 'pending' }),
  ];

  it('puts attention first: changed, gaps, new; then carried over; then reviewed', () => {
    const sections = groupValues(values);
    expect(sections.map((s) => [s.key, s.values.map((v) => v.id)])).toEqual([
      ['needs_review', ['changed', 'gap', 'new', 'new2']],
      ['carried_over', ['carried']],
      ['reviewed', ['approved', 'corrected']],
    ]);
  });

  it('omits empty sections and flattens in display order', () => {
    expect(groupValues([value({ id: 'a', state: 'approved' })]).map((s) => s.key)).toEqual([
      'reviewed',
    ]);
    expect(orderValues(values)[0]?.id).toBe('changed');
  });
});

describe('reviewedSummary', () => {
  it('counts carried-over reviews as reviewed', () => {
    expect(reviewedSummary(progress({ pending: 2, carried_over: 3, total: 5 }))).toBe(
      '3 of 5 reviewed · 2 need review',
    );
  });
  it('agrees in number', () => {
    expect(reviewedSummary(progress({ approved: 4, pending: 1, total: 5 }))).toBe(
      '4 of 5 reviewed · 1 needs review',
    );
  });
  it('confirms when everything is reviewed', () => {
    expect(reviewedSummary(progress({ approved: 4, carried_over: 1, total: 5 }))).toBe(
      'All 5 reviewed',
    );
  });
});

describe('splitHighlights', () => {
  it('splits text into plain and highlighted segments by offsets', () => {
    const segments = splitHighlights('Total due: $5,230.29 now', [{ id: 'a', start: 11, end: 20 }]);
    expect(segments).toEqual([
      { text: 'Total due: ', start: 0, ids: [] },
      { text: '$5,230.29', start: 11, ids: ['a'] },
      { text: ' now', start: 20, ids: [] },
    ]);
  });

  it('handles overlapping ranges', () => {
    const segments = splitHighlights('abcdefgh', [
      { id: 'a', start: 1, end: 5 },
      { id: 'b', start: 3, end: 7 },
    ]);
    expect(segments.map((s) => [s.text, s.ids])).toEqual([
      ['a', []],
      ['bc', ['a']],
      ['de', ['a', 'b']],
      ['fg', ['b']],
      ['h', []],
    ]);
  });

  it('clamps out-of-range offsets and ignores empty ranges', () => {
    expect(splitHighlights('abc', [{ id: 'a', start: 2, end: 99 }]).map((s) => s.text)).toEqual([
      'ab',
      'c',
    ]);
    expect(splitHighlights('abc', [{ id: 'a', start: 2, end: 2 }])).toEqual([
      { text: 'abc', start: 0, ids: [] },
    ]);
    expect(splitHighlights('', [{ id: 'a', start: 0, end: 1 }])).toEqual([]);
  });

  it('keeps the full text when concatenated', () => {
    const text = 'Lease start: 2025-09-14\nDeposit: $3,000';
    const segments = splitHighlights(text, [
      { id: 'a', start: 0, end: 23 },
      { id: 'b', start: 13, end: 23 },
    ]);
    expect(segments.map((s) => s.text).join('')).toBe(text);
  });
});

describe('formatRelativeTime', () => {
  const now = Date.parse('2026-11-27T12:00:00Z');
  it('describes recent times relatively', () => {
    expect(formatRelativeTime('2026-11-27T11:59:50Z', now)).toBe('just now');
    expect(formatRelativeTime('2026-11-27T11:55:00Z', now)).toBe('5 minutes ago');
    expect(formatRelativeTime('2026-11-27T09:00:00Z', now)).toBe('3 hours ago');
    expect(formatRelativeTime('2026-11-26T12:00:00Z', now)).toBe('yesterday');
  });
});
