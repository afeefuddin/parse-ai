import { FIELDS, type DocumentType } from '@parse/contracts';
import { MockLanguageModelV4 } from 'ai/test';
import { collapseWhitespace } from './evidence.js';
import { documentTextFromPrompt } from './prompt.js';
import type { LlmConfig } from './types.js';

type CallOptions = Parameters<MockLanguageModelV4['doGenerate']>[0];
type Entry = { found: boolean; value: string; evidence: string; reason: string };

/** Same-line whitespace only, so a label never captures text from the following line. */
const SP = String.raw`[^\S\n]*`;
const MONEY = String.raw`[$€£][\d,]+(?:\.\d+)?`;
const PERCENT = String.raw`\d+(?:\.\d+)?%`;

/**
 * Per-field rule: the whole match is the evidence (a labelled passage as it appears in the text),
 * capture group 1 is the value. `null` means the first non-empty line (where issuers print their name).
 */
const RULES: Record<string, RegExp | null> = {
  invoice_number: new RegExp(String.raw`^Invoice Number:${SP}(\S.*)$`, 'm'),
  issue_date: new RegExp(String.raw`^Issue Date:${SP}(\S.*)$`, 'm'),
  due_date: new RegExp(String.raw`^Due Date:${SP}(\S.*)$`, 'm'),
  vendor_name: null,
  total_amount: new RegExp(String.raw`Total Due:${SP}(${MONEY})`),
  tenant_name: /and\s+([A-Z][^()]*?)\s+\("Tenant"\)/,
  monthly_rent: new RegExp(String.raw`monthly rent of\s+(${MONEY})`),
  security_deposit: new RegExp(String.raw`the sum of\s+(${MONEY})\s+as a security deposit`),
  lease_start: /commencing on\s+([A-Z][a-z]+\.?\s+\d{1,2},\s+\d{4})/,
  term_months: /term of this Lease shall be\s+(.+?\(\d+\))\s+months/s,
  report_quarter: new RegExp(String.raw`^Reporting Period:${SP}(\S.*)$`, 'm'),
  market_area: new RegExp(String.raw`^Market Area:${SP}(\S.*)$`, 'm'),
  vacancy_rate: new RegExp(String.raw`vacancy rate declined to\s+(${PERCENT})`),
  average_rent_1br: new RegExp(String.raw`one-bedroom unit reached\s+(${MONEY})`),
  year_over_year_rent_growth: new RegExp(String.raw`year-over-year increase of\s+(${PERCENT})`),
  median_household_income: new RegExp(String.raw`median household income[^$€£]{0,40}?(${MONEY})`, 'i'),
};

/**
 * Deterministic, offline stand-in for a real provider. It is an AI SDK language model, so the exact
 * structured-output + validation path of real providers runs; the answer is computed from the
 * document text found in the prompt using a small label map.
 */
export function createMockModel(config: LlmConfig, docType: DocumentType): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: 'mock',
    modelId: config.model,
    doGenerate: async (options) => {
      if (config.mockDelayMs) await sleep(config.mockDelayMs, options.abortSignal);
      if (config.mockFail) throw new Error('Mock LLM failure (LLM_MOCK_FAIL is set)');
      const text = documentTextFromPrompt(userText(options));
      if (text === null) throw new Error('Mock LLM: no delimited document text in prompt');
      const output = Object.fromEntries(FIELDS[docType].map(({ field }) => [field, answer(field, text)]));
      return {
        content: [{ type: 'text', text: JSON.stringify(output) }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 0, noCache: 0, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 0, text: 0, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}

function answer(field: string, text: string): Entry {
  const rule = RULES[field];
  if (rule === null) {
    const line = text.split('\n').find((l) => l.trim() !== '');
    return line ? found(line, line) : notFound(field);
  }
  const match = rule?.exec(text);
  if (!match?.[1]) return notFound(field);
  return found(match[1], match[0]);
}

const found = (value: string, evidence: string): Entry => ({
  found: true,
  value: collapseWhitespace(value),
  evidence: collapseWhitespace(evidence),
  reason: '',
});

const notFound = (field: string): Entry => ({
  found: false,
  value: '',
  evidence: '',
  reason: `No ${field.replaceAll('_', ' ')} stated in the document`,
});

function userText(options: CallOptions): string {
  return options.prompt
    .filter((m) => m.role === 'user')
    .flatMap((m) => m.content)
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n');
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'));
    });
  });
}
