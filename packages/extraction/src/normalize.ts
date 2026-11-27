import type { FieldType, Money, NormalizedValue } from '@parse/contracts';
import { collapseWhitespace } from './evidence.js';
import type { NormalizeResult } from './types.js';

/** Turn an LLM raw value (as written in the document) into its typed form. Never throws. */
export function normalizeValue(type: FieldType, raw: string): NormalizeResult {
  const s = collapseWhitespace(raw);
  if (s === '') return fail(`Empty value cannot be read as a ${type}`);
  switch (type) {
    case 'string':
      return ok(s);
    case 'date':
      return normalizeDate(s);
    case 'money':
      return normalizeMoney(s);
    case 'number':
      return normalizeNumber(s);
    case 'percent':
      return normalizePercent(s);
  }
}

const ok = (value: NormalizedValue): NormalizeResult => ({ ok: true, value });
const fail = (reason: string): NormalizeResult => ({ ok: false, reason });

// ---- date ----

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
  nov: 11, november: 11, dec: 12, december: 12,
};

function normalizeDate(s: string): NormalizeResult {
  const parts = parseDateParts(s);
  if (!parts) return fail(`"${s}" is not a recognized date (expected e.g. 2025-03-01, March 1, 2025, 03/01/2025)`);
  const { y, m, d } = parts;
  // Round-trip through UTC to reject impossible days such as February 30.
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (m < 1 || m > 12 || probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    return fail(`"${s}" is not a valid calendar date`);
  }
  return ok(`${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
}

function parseDateParts(s: string): { y: number; m: number; d: number } | null {
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (match) return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };

  // Slash dates are read as US month/day/year: the fixtures and target documents are US-issued.
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (match) return { y: Number(match[3]), m: Number(match[1]), d: Number(match[2]) };

  match = /^([A-Za-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(s);
  if (match) {
    const m = MONTHS[match[1]!.toLowerCase()];
    return m ? { y: Number(match[3]), m, d: Number(match[2]) } : null;
  }

  match = /^(\d{1,2})(?:st|nd|rd|th)? ([A-Za-z]+)\.?,? (\d{4})$/.exec(s);
  if (match) {
    const m = MONTHS[match[2]!.toLowerCase()];
    return m ? { y: Number(match[3]), m, d: Number(match[1]) } : null;
  }
  return null;
}

// ---- money ----

const SYMBOL_CURRENCY: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP' };
const AMOUNT = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?`;
const MONEY_PATTERNS: RegExp[] = [
  new RegExp(String.raw`^(-)?([$€£]) ?(-)?${AMOUNT}$`),
  new RegExp(String.raw`^(-)?([A-Z]{3}) ?(-)?${AMOUNT}$`),
];
const MONEY_SUFFIX = new RegExp(String.raw`^(-)?${AMOUNT} ?([A-Z]{3})$`);

function normalizeMoney(s: string): NormalizeResult {
  for (const re of MONEY_PATTERNS) {
    const m = re.exec(s);
    if (m) {
      const code = m[2]!;
      return ok(money(Boolean(m[1] ?? m[3]), m[4]!, m[5], SYMBOL_CURRENCY[code] ?? code));
    }
  }
  const m = MONEY_SUFFIX.exec(s);
  if (m) return ok(money(Boolean(m[1]), m[2]!, m[3], m[4]!));
  return fail(`"${s}" is not a recognized amount with a currency (expected e.g. $1,234.56 or 1234.56 EUR)`);
}

/** Amount kept as a decimal string: no float conversion, so cents are never rounded. */
function money(negative: boolean, integer: string, fraction: string | undefined, currency: string): Money {
  return { amount: `${negative ? '-' : ''}${integer.replaceAll(',', '')}${fraction ?? ''}`, currency };
}

// ---- number ----

const NUMERIC_TOKEN = /-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g;
const ONES: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const LARGE_WORDS = /\b(hundred|thousand|million|billion)\b/i;

function normalizeNumber(s: string): NormalizeResult {
  const digits = [...s.matchAll(NUMERIC_TOKEN)].map((m) => Number(m[0].replaceAll(',', '')));
  const words = parseNumberWords(s);
  if (digits.length > 1) return fail(`"${s}" contains more than one number`);
  if (digits.length === 1) {
    const n = digits[0]!;
    // "twenty-four (25)" is self-contradictory; refuse rather than guess which half is right.
    if (words !== null && words !== n) return fail(`"${s}" spells out a different number than its digits`);
    return ok(n);
  }
  if (words !== null) return ok(words);
  return fail(`"${s}" is not a recognized number`);
}

/** Number words up to ninety-nine (enough for lease terms); larger spelled-out numbers are rejected. */
function parseNumberWords(s: string): number | null {
  if (LARGE_WORDS.test(s)) return null;
  const tens = Object.keys(TENS).join('|');
  const ones = Object.keys(ONES).join('|');
  const re = new RegExp(String.raw`\b(?:(${tens})(?:[- ](${ones}))?|(${ones}))\b`, 'gi');
  const found = [...s.matchAll(re)];
  if (found.length !== 1) return null;
  const [, ten, unit, single] = found[0]!;
  if (single) return ONES[single.toLowerCase()]!;
  const unitValue = unit ? ONES[unit.toLowerCase()]! : 0;
  if (unitValue >= 10) return null;
  return TENS[ten!.toLowerCase()]! + unitValue;
}

// ---- percent ----

const PERCENT = /^(-?\d+(?:\.\d+)?) ?(%|percent|per cent)?$/i;

function normalizePercent(s: string): NormalizeResult {
  const m = PERCENT.exec(s);
  if (!m) return fail(`"${s}" is not a recognized percentage (expected e.g. 4.2%)`);
  return ok(Number(m[1]));
}
