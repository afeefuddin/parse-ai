import { FIELDS, type DocumentType, type FieldDef } from '@parse/contracts';
import { generateText, NoObjectGeneratedError, NoOutputGeneratedError, Output, type LanguageModel } from 'ai';
import { z } from 'zod';
import { ExtractionError } from './errors.js';
import { collapseWhitespace, locateEvidence } from './evidence.js';
import { configProblem, resolveModel } from './llm.js';
import { normalizeValue } from './normalize.js';
import { buildPrompt } from './prompt.js';
import type { ExtractedField, ExtractionOutcome, LlmConfig } from './types.js';

/** Generous for a one-shot structured extraction; a hung provider otherwise holds the claim forever. */
export const DEFAULT_LLM_TIMEOUT_MS = 120_000;

// No nullable/union members on purpose: providers cap union-typed parameters in strict structured output
// (Anthropic: 16), and three nullable strings per field exceeded it at 6 fields. "Absent" is found=false
// plus empty strings instead.
const entrySchema = z.object({
  found: z.boolean(),
  value: z.string(),
  evidence: z.string(),
  reason: z.string(),
});
type Entry = z.infer<typeof entrySchema>;

/** One required key per field, so a schema-valid response is complete by construction. */
export function extractionSchema(docType: DocumentType) {
  return z.object(Object.fromEntries(FIELDS[docType].map(({ field }) => [field, entrySchema])));
}

/** Calls the LLM and validates every field (evidence verbatim in `text`, value normalizable). Throws ExtractionError. */
export async function extractDocument(input: {
  text: string;
  docType: DocumentType;
  config: LlmConfig;
  /** Cancels the in-flight LLM request (worker shutdown, lost claim). */
  abortSignal?: AbortSignal;
}): Promise<ExtractionOutcome> {
  const { text, docType, config, abortSignal } = input;
  const problem = configProblem(config);
  if (problem) throw new ExtractionError('llm_not_configured', problem);
  let model: LanguageModel;
  try {
    model = resolveModel(config, docType);
  } catch (err) {
    throw new ExtractionError('llm_not_configured', `LLM not configured: ${errorMessage(err)}`);
  }
  return extractWithModel({
    text,
    docType,
    model,
    provider: config.provider,
    modelId: config.model,
    timeoutMs: config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS,
    abortSignal,
  });
}

/** extractDocument with an already-built model; the seam tests use to inject AI SDK mock models. */
export async function extractWithModel(input: {
  text: string;
  docType: DocumentType;
  model: LanguageModel;
  provider: string;
  modelId: string;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
}): Promise<ExtractionOutcome> {
  const { text, docType, model, provider, modelId, timeoutMs = DEFAULT_LLM_TIMEOUT_MS, abortSignal } = input;
  const prompt = buildPrompt(docType, text);

  let output: Record<string, Entry>;
  let rawResponse: unknown;
  try {
    const result = await generateText({
      model,
      system: prompt.system,
      prompt: prompt.user,
      output: Output.object({ schema: extractionSchema(docType) }),
      temperature: 0,
      timeout: timeoutMs,
      abortSignal,
    });
    output = result.output;
    rawResponse = { output, finishReason: result.finishReason, usage: result.usage };
  } catch (err) {
    // The caller cancelled: surface its reason untouched so it isn't recorded as an LLM failure.
    if (abortSignal?.aborted) throw abortSignal.reason;
    if (isAbortError(err)) {
      throw new ExtractionError('llm_error', `LLM call timed out after ${timeoutMs} ms`, { prompt });
    }
    if (NoObjectGeneratedError.isInstance(err)) {
      throw new ExtractionError('invalid_response', `LLM response did not match the expected schema: ${err.message}`, {
        prompt,
        rawResponse: { text: err.text, finishReason: err.finishReason, usage: err.usage },
      });
    }
    if (NoOutputGeneratedError.isInstance(err)) {
      throw new ExtractionError('invalid_response', `LLM returned no structured output: ${err.message}`, { prompt });
    }
    throw new ExtractionError('llm_error', errorMessage(err), { prompt });
  }

  return {
    provider,
    model: modelId,
    prompt,
    rawResponse,
    fields: FIELDS[docType].map((def) => validateField(def, output[def.field], text)),
  };
}

function validateField(def: FieldDef, entry: Entry | undefined, text: string): ExtractedField {
  const gap = (gapReason: string): ExtractedField => ({
    field: def.field,
    fieldType: def.type,
    isGap: true,
    rawValue: null,
    normalizedValue: null,
    evidenceQuote: null,
    evidenceStart: null,
    evidenceEnd: null,
    gapReason,
  });

  const value = entry?.found ? entry.value.trim() : '';
  if (value === '') return gap(entry?.reason.trim() || 'Not found in document');
  const evidence = entry?.evidence.trim() ?? '';
  if (evidence === '') return gap('No evidence quote provided');

  // The quote must exist in the document: this is what rejects hallucinated values.
  const location = locateEvidence(text, evidence);
  if (!location) return gap('Evidence quote not found verbatim in document text');
  if (!collapseWhitespace(evidence).toLowerCase().includes(collapseWhitespace(value).toLowerCase())) {
    return gap('Value does not appear in its evidence quote');
  }

  const normalized = normalizeValue(def.type, value);
  if (!normalized.ok) return gap(normalized.reason);

  return {
    field: def.field,
    fieldType: def.type,
    isGap: false,
    rawValue: value,
    normalizedValue: normalized.value,
    evidenceQuote: text.slice(location.start, location.end),
    evidenceStart: location.start,
    evidenceEnd: location.end,
    gapReason: null,
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** With the caller's signal not aborted, an abort-shaped error can only come from our own timeout. */
function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
}
