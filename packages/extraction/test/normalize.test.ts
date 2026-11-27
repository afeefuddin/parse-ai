import { describe, expect, it } from 'vitest';
import type { FieldType } from '@parse/contracts';
import { normalizeValue } from '../src/index.js';

describe('normalizeValue: string', () => {
  it.each([
    ['  INV-2025-0847 ', 'INV-2025-0847'],
    ['Dana Okafor', 'Dana Okafor'],
    ['Eastport-Harborview\n Submarket', 'Eastport-Harborview Submarket'],
  ])('%j → %j', (raw, expected) => {
    expect(normalizeValue('string', raw)).toEqual({ ok: true, value: expected });
  });

  it('rejects an empty string', () => {
    expect(normalizeValue('string', '   ')).toMatchObject({ ok: false });
  });
});

describe('normalizeValue: date', () => {
  it.each([
    ['2025-09-14', '2025-09-14'],
    ['March 1, 2025', '2025-03-01'],
    ['Mar 1, 2025', '2025-03-01'],
    ['Sept 30, 2025', '2025-09-30'],
    ['1 March 2025', '2025-03-01'],
    ['09/14/2025', '2025-09-14'],
    ['9/4/2025', '2025-09-04'],
    ['February 28, 2027', '2027-02-28'],
    ['February 29, 2024', '2024-02-29'],
  ])('%j → %j', (raw, expected) => {
    expect(normalizeValue('date', raw)).toEqual({ ok: true, value: expected });
  });

  it.each(['February 30, 2025', '2025-13-01', '2025-02-29', '13/01/2025', 'next Tuesday', 'Q3 2025', ''])(
    'rejects %j with a human-readable reason',
    (raw) => {
      const result = normalizeValue('date', raw);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(/date/i);
    },
  );
});

describe('normalizeValue: money', () => {
  it.each([
    ['$5,230.29', { amount: '5230.29', currency: 'USD' }],
    ['$1,985', { amount: '1985', currency: 'USD' }],
    ['$2,350.00', { amount: '2350.00', currency: 'USD' }],
    ['USD 1,000.50', { amount: '1000.50', currency: 'USD' }],
    ['1,000.50 USD', { amount: '1000.50', currency: 'USD' }],
    ['€99.90', { amount: '99.90', currency: 'EUR' }],
    ['EUR 12', { amount: '12', currency: 'EUR' }],
    ['£7.5', { amount: '7.5', currency: 'GBP' }],
    ['$ 3,525.00', { amount: '3525.00', currency: 'USD' }],
    ['-$10.00', { amount: '-10.00', currency: 'USD' }],
    ['$0.10', { amount: '0.10', currency: 'USD' }],
  ])('%j → %j', (raw, expected) => {
    expect(normalizeValue('money', raw)).toEqual({ ok: true, value: expected });
  });

  it('keeps precision without float math', () => {
    expect(normalizeValue('money', '$12,345,678,901,234.56')).toEqual({
      ok: true,
      value: { amount: '12345678901234.56', currency: 'USD' },
    });
  });

  it.each(['5230.29', '$5,23,0.29', '$abc', 'about $5k', '$', ''])('rejects %j', (raw) => {
    expect(normalizeValue('money', raw)).toMatchObject({ ok: false });
  });
});

describe('normalizeValue: number', () => {
  it.each([
    ['24', 24],
    ['twenty-four (24)', 24],
    ['twenty-four', 24],
    ['twelve', 12],
    ['ninety-nine', 99],
    ['1,200', 1200],
    ['2.5', 2.5],
    ['24 months', 24],
  ])('%j → %j', (raw, expected) => {
    expect(normalizeValue('number', raw)).toEqual({ ok: true, value: expected });
  });

  it.each(['a couple', 'one hundred', '12 or 24', 'twenty-four (25)', ''])('rejects %j', (raw) => {
    expect(normalizeValue('number', raw)).toMatchObject({ ok: false });
  });
});

describe('normalizeValue: percent', () => {
  it.each([
    ['4.2%', 4.2],
    ['3.8 percent', 3.8],
    ['8.625%', 8.625],
    ['-1.5%', -1.5],
    ['12 per cent', 12],
    ['4.2', 4.2],
  ])('%j → %j', (raw, expected) => {
    expect(normalizeValue('percent', raw)).toEqual({ ok: true, value: expected });
  });

  it.each(['low', '%', '4.2% to 4.9%', ''])('rejects %j', (raw) => {
    expect(normalizeValue('percent', raw)).toMatchObject({ ok: false });
  });
});

describe('normalizeValue never throws', () => {
  it.each<FieldType>(['string', 'date', 'money', 'number', 'percent'])('for type %s on junk input', (type) => {
    expect(() => normalizeValue(type, '\u0000￿%%$$//')).not.toThrow();
  });
});
