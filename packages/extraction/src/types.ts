import type { FieldType, NormalizedValue } from '@parse/contracts';

export type NormalizeResult = { ok: true; value: NormalizedValue } | { ok: false; reason: string };

export interface LlmConfig {
  provider: 'anthropic' | 'openai' | 'openai-compatible' | 'mock';
  model: string;
  apiKey?: string;
  baseUrl?: string;
  /** Upper bound for one LLM call, retries included. Unset means DEFAULT_LLM_TIMEOUT_MS. */
  timeoutMs?: number;
  /** mock only: artificial latency, to exercise crash/supersede scenarios. */
  mockDelayMs?: number;
  /** mock only: make the call fail. */
  mockFail?: boolean;
}

export interface ExtractedField {
  field: string;
  fieldType: FieldType;
  isGap: boolean;
  rawValue: string | null;
  normalizedValue: NormalizedValue | null;
  evidenceQuote: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  gapReason: string | null;
}

export interface ExtractionOutcome {
  provider: string;
  model: string;
  prompt: { system: string; user: string };
  rawResponse: unknown;
  /** Exactly one entry per expected field of docType, in FIELDS order. */
  fields: ExtractedField[];
}

export interface ComparableValue {
  field: string;
  isGap: boolean;
  normalizedValue: NormalizedValue | null;
  evidenceQuote: string | null;
  gapReason: string | null;
}
