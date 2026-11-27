import { describe, expect, it } from 'vitest';
import { compareToBase, type ComparableValue } from '../src/index.js';

const value = (over: Partial<ComparableValue> = {}): ComparableValue => ({
  field: 'total_amount',
  isGap: false,
  normalizedValue: { amount: '5230.29', currency: 'USD' },
  evidenceQuote: 'Total Due: $5,230.29',
  gapReason: null,
  ...over,
});

describe('compareToBase', () => {
  it('is new when the field has no base value', () => {
    expect(compareToBase(undefined, value())).toBe('new');
  });

  it('is unchanged for deep-equal money and the same quote', () => {
    expect(compareToBase(value(), value({ normalizedValue: { amount: '5230.29', currency: 'USD' } }))).toBe('unchanged');
  });

  it('ignores whitespace differences in the quote', () => {
    expect(compareToBase(value(), value({ evidenceQuote: 'Total Due:      $5,230.29' }))).toBe('unchanged');
  });

  it('is changed when the normalized value differs', () => {
    expect(compareToBase(value(), value({ normalizedValue: { amount: '6126.45', currency: 'USD' } }))).toBe('changed');
  });

  it('is changed when only the currency differs', () => {
    expect(compareToBase(value(), value({ normalizedValue: { amount: '5230.29', currency: 'EUR' } }))).toBe('changed');
  });

  it('is changed when the value is equal but the quote differs', () => {
    expect(compareToBase(value(), value({ evidenceQuote: 'Amount: $5,230.29' }))).toBe('changed');
  });

  it('compares primitive normalized values', () => {
    const base = value({ field: 'due_date', normalizedValue: '2025-10-14', evidenceQuote: 'Due Date: 2025-10-14' });
    expect(compareToBase(base, { ...base })).toBe('unchanged');
    expect(compareToBase(base, { ...base, normalizedValue: '2025-11-13', evidenceQuote: 'Due Date: 2025-11-13' })).toBe(
      'changed',
    );
  });

  it('is unchanged when both are gaps with the same reason', () => {
    const gap = value({ isGap: true, normalizedValue: null, evidenceQuote: null, gapReason: 'Not found in document' });
    expect(compareToBase(gap, { ...gap })).toBe('unchanged');
  });

  it('is changed when both are gaps with different reasons', () => {
    const gap = value({ isGap: true, normalizedValue: null, evidenceQuote: null, gapReason: 'Not found in document' });
    expect(compareToBase(gap, { ...gap, gapReason: 'Evidence quote not found verbatim in document text' })).toBe(
      'changed',
    );
  });

  it('is changed when a value becomes a gap or a gap gets filled', () => {
    const gap = value({ isGap: true, normalizedValue: null, evidenceQuote: null, gapReason: 'Not found in document' });
    expect(compareToBase(value(), gap)).toBe('changed');
    expect(compareToBase(gap, value())).toBe('changed');
  });
});
