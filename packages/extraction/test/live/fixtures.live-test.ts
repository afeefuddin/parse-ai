import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { DocumentType } from '@parse/contracts';
import { describe, expect, it } from 'vitest';
import { extractDocument, llmConfigFromEnv, parsePdf } from '../../src/index.js';
import { readFixture, type FIXTURES } from '../fixtures.js';

// Runs the real configured provider (root .env) against the fixtures. Not part of `pnpm test`.
const envFile = fileURLToPath(new URL('../../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);
const config = llmConfigFromEnv();
const live = config.provider !== 'mock' && Boolean(config.model) && Boolean(config.apiKey ?? config.baseUrl);

const CASES: [keyof typeof FIXTURES, DocumentType, Record<string, unknown>][] = [
  ['invoiceV1', 'invoice', { due_date: '2025-10-14', total_amount: { amount: '5230.29', currency: 'USD' } }],
  ['invoiceV2', 'invoice', { due_date: '2025-11-13', total_amount: { amount: '6126.45', currency: 'USD' } }],
  ['lease', 'lease', { tenant_name: 'Dana Okafor', lease_start: '2025-03-01', term_months: 24 }],
  ['marketReport', 'market_report', { vacancy_rate: 4.2, year_over_year_rent_growth: 3.8, median_household_income: null }],
];

describe.skipIf(!live)(`live provider ${config.provider}/${config.model}`, () => {
  it.each(CASES)('extracts %s', async (name, docType, expected) => {
    const text = await parsePdf(await readFixture(name));
    const outcome = await extractDocument({ text, docType, config });
    const values = Object.fromEntries(outcome.fields.map((f) => [f.field, f.normalizedValue]));
    expect(values).toMatchObject(expected);
  }, 120_000);
});
