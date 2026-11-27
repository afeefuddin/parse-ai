import { describe, expect, it } from 'vitest';
import type { DocumentType, NormalizedValue } from '@parse/contracts';
import { compareToBase, ExtractionError, extractDocument, locateEvidence, parsePdf } from '../src/index.js';
import { readFixture, type FIXTURES } from './fixtures.js';

const MOCK = { provider: 'mock', model: 'mock-extractor' } as const;

async function extractFixture(name: keyof typeof FIXTURES, docType: DocumentType) {
  const text = await parsePdf(await readFixture(name));
  return { text, outcome: await extractDocument({ text, docType, config: MOCK }) };
}

const valuesOf = (fields: { field: string; normalizedValue: NormalizedValue | null }[]) =>
  Object.fromEntries(fields.map((f) => [f.field, f.normalizedValue]));

describe('mock provider end-to-end on the fixtures', () => {
  it('extracts invoice v1', async () => {
    const { outcome } = await extractFixture('invoiceV1', 'invoice');
    expect(valuesOf(outcome.fields)).toEqual({
      invoice_number: 'INV-2025-0847',
      issue_date: '2025-09-14',
      due_date: '2025-10-14',
      vendor_name: 'MERIDIAN OFFICE SUPPLIES LLC',
      total_amount: { amount: '5230.29', currency: 'USD' },
    });
    expect(outcome.fields.find((f) => f.field === 'total_amount')?.evidenceQuote).toBe('Total Due: $5,230.29');
    expect(outcome.provider).toBe('mock');
  });

  it('extracts invoice v2', async () => {
    const { outcome } = await extractFixture('invoiceV2', 'invoice');
    expect(valuesOf(outcome.fields)).toEqual({
      invoice_number: 'INV-2025-0847',
      issue_date: '2025-09-14',
      due_date: '2025-11-13',
      vendor_name: 'MERIDIAN OFFICE SUPPLIES LLC',
      total_amount: { amount: '6126.45', currency: 'USD' },
    });
  });

  it('extracts the lease', async () => {
    const { outcome } = await extractFixture('lease', 'lease');
    expect(valuesOf(outcome.fields)).toEqual({
      tenant_name: 'Dana Okafor',
      monthly_rent: { amount: '2350.00', currency: 'USD' },
      security_deposit: { amount: '3525.00', currency: 'USD' },
      lease_start: '2025-03-01',
      term_months: 24,
    });
  });

  it('extracts the market report and leaves median household income as a gap', async () => {
    const { outcome } = await extractFixture('marketReport', 'market_report');
    expect(valuesOf(outcome.fields)).toEqual({
      report_quarter: 'Q3 2025',
      market_area: 'Eastport-Harborview Submarket',
      vacancy_rate: 4.2,
      average_rent_1br: { amount: '1985', currency: 'USD' },
      year_over_year_rent_growth: 3.8,
      median_household_income: null,
    });
    const income = outcome.fields.find((f) => f.field === 'median_household_income')!;
    expect(income.isGap).toBe(true);
    expect(income.gapReason).toMatch(/median household income/i);
  });

  it('produces evidence that locates in the document text for every filled field', async () => {
    for (const [name, type] of [
      ['invoiceV1', 'invoice'],
      ['invoiceV2', 'invoice'],
      ['lease', 'lease'],
      ['marketReport', 'market_report'],
    ] as const) {
      const { text, outcome } = await extractFixture(name, type);
      for (const f of outcome.fields.filter((x) => !x.isGap)) {
        expect(locateEvidence(text, f.evidenceQuote!)).toEqual({ start: f.evidenceStart, end: f.evidenceEnd });
      }
    }
  });

  it('marks exactly due_date and total_amount as changed from invoice v1 to v2', async () => {
    const v1 = (await extractFixture('invoiceV1', 'invoice')).outcome.fields;
    const v2 = (await extractFixture('invoiceV2', 'invoice')).outcome.fields;
    const kinds = Object.fromEntries(v2.map((next) => [next.field, compareToBase(v1.find((b) => b.field === next.field), next)]));
    expect(kinds).toEqual({
      invoice_number: 'unchanged',
      issue_date: 'unchanged',
      due_date: 'changed',
      vendor_name: 'unchanged',
      total_amount: 'changed',
    });
  });

  it('fails with llm_error when mockFail is set', async () => {
    const err = await extractDocument({ text: 'Invoice Number: X', docType: 'invoice', config: { ...MOCK, mockFail: true } }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ExtractionError);
    expect(err).toMatchObject({ kind: 'llm_error' });
  });

  it('waits mockDelayMs before answering', async () => {
    const started = Date.now();
    await extractDocument({ text: 'Invoice Number: X', docType: 'invoice', config: { ...MOCK, mockDelayMs: 120 } });
    expect(Date.now() - started).toBeGreaterThanOrEqual(110);
  });

  it('returns gaps with reasons for a document with none of the labels', async () => {
    const outcome = await extractDocument({ text: 'Nothing to see here.', docType: 'lease', config: MOCK });
    expect(outcome.fields.every((f) => f.isGap && f.gapReason)).toBe(true);
  });
});
