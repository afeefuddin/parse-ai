import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { ExtractionError, extractDocument } from '../src/index.js';
import { extractWithModel } from '../src/extract.js';

const INVOICE_TEXT = [
  'MERIDIAN OFFICE SUPPLIES LLC',
  'INVOICE',
  'Invoice Number: INV-2025-0847',
  'Issue Date: 2025-09-14',
  'Due Date: 2025-10-14',
  'Subtotal:       $4,815.00',
  'Total Due:      $5,230.29',
].join('\n');

const GOOD = {
  invoice_number: { found: true, value: 'INV-2025-0847', evidence: 'Invoice Number: INV-2025-0847', reason: '' },
  issue_date: { found: true, value: '2025-09-14', evidence: 'Issue Date: 2025-09-14', reason: '' },
  due_date: { found: true, value: '2025-10-14', evidence: 'Due Date: 2025-10-14', reason: '' },
  vendor_name: { found: true, value: 'MERIDIAN OFFICE SUPPLIES LLC', evidence: 'MERIDIAN OFFICE SUPPLIES LLC', reason: '' },
  total_amount: { found: true, value: '$5,230.29', evidence: 'Total Due: $5,230.29', reason: '' },
};

type Entry = { found: boolean; value: string; evidence: string; reason: string };

function modelReturningText(text: string): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: 'end_turn' },
      usage: {
        inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 50, text: 50, reasoning: undefined },
      },
      warnings: [],
    }),
  });
}

/** Never answers; rejects only when the request's abort signal fires, like a real HTTP call. */
function hangingModel(onCall: (signal: AbortSignal | undefined) => void): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: ({ abortSignal }) => {
      onCall(abortSignal);
      return new Promise((_, reject) => {
        if (abortSignal?.aborted) return reject(abortSignal.reason as Error);
        abortSignal?.addEventListener('abort', () => reject(abortSignal.reason as Error), { once: true });
      });
    },
  });
}

const modelReturning = (output: Record<string, Entry>) => modelReturningText(JSON.stringify(output));

const run = (model: MockLanguageModelV4, text = INVOICE_TEXT) =>
  extractWithModel({ text, docType: 'invoice', model, provider: 'test', modelId: 'test-model' });

const field = async (output: Record<string, Entry>, name: string) =>
  (await run(modelReturning(output))).fields.find((f) => f.field === name)!;

describe('extractDocument with a mocked language model', () => {
  it('returns one validated field per expected field, in FIELDS order', async () => {
    const outcome = await run(modelReturning(GOOD));
    expect(outcome.fields.map((f) => f.field)).toEqual([
      'invoice_number',
      'issue_date',
      'due_date',
      'vendor_name',
      'total_amount',
    ]);
    expect(outcome.fields.every((f) => !f.isGap)).toBe(true);
    expect(outcome.provider).toBe('test');
    expect(outcome.model).toBe('test-model');
  });

  it('maps a good field to normalized value plus raw evidence offsets', async () => {
    const total = await field(GOOD, 'total_amount');
    expect(total).toEqual({
      field: 'total_amount',
      fieldType: 'money',
      isGap: false,
      rawValue: '$5,230.29',
      normalizedValue: { amount: '5230.29', currency: 'USD' },
      evidenceQuote: 'Total Due:      $5,230.29',
      evidenceStart: INVOICE_TEXT.indexOf('Total Due:'),
      evidenceEnd: INVOICE_TEXT.length,
      gapReason: null,
    });
  });

  it('returns the prompt and the raw structured response for logging', async () => {
    const outcome = await run(modelReturning(GOOD));
    expect(outcome.prompt.user).toContain(INVOICE_TEXT);
    expect(outcome.prompt.system.length).toBeGreaterThan(0);
    expect(outcome.rawResponse).toMatchObject({ output: GOOD, finishReason: 'stop' });
  });

  it('sends the prompt to the model at temperature 0 with a JSON schema response format', async () => {
    const model = modelReturning(GOOD);
    await run(model);
    const call = model.doGenerateCalls[0]!;
    expect(call.temperature).toBe(0);
    expect(call.responseFormat).toMatchObject({ type: 'json' });
  });

  it('turns a fabricated evidence quote into a gap', async () => {
    const f = await field({ ...GOOD, total_amount: { found: true, value: '$5,320.29', evidence: 'Total Due: $5,320.29', reason: '' } }, 'total_amount');
    expect(f).toMatchObject({
      isGap: true,
      rawValue: null,
      normalizedValue: null,
      evidenceQuote: null,
      evidenceStart: null,
      evidenceEnd: null,
      gapReason: 'Evidence quote not found verbatim in document text',
    });
  });

  it('turns a value that is not inside its evidence quote into a gap', async () => {
    const f = await field({ ...GOOD, total_amount: { found: true, value: '$4,815.00', evidence: 'Total Due: $5,230.29', reason: '' } }, 'total_amount');
    expect(f).toMatchObject({ isGap: true, evidenceQuote: null, gapReason: 'Value does not appear in its evidence quote' });
  });

  it('accepts a value whose case or spacing differs from the quote', async () => {
    const f = await field(
      { ...GOOD, vendor_name: { found: true, value: 'Meridian  Office Supplies LLC', evidence: 'MERIDIAN OFFICE SUPPLIES LLC', reason: '' } },
      'vendor_name',
    );
    expect(f).toMatchObject({ isGap: false, normalizedValue: 'Meridian Office Supplies LLC' });
  });

  it('turns a null value into a gap carrying the model reason', async () => {
    const f = await field({ ...GOOD, due_date: { found: false, value: '', evidence: '', reason: 'No due date stated' } }, 'due_date');
    expect(f).toMatchObject({ isGap: true, rawValue: null, evidenceQuote: null, gapReason: 'No due date stated' });
  });

  it('treats found=false as a gap even when the model also returned a value', async () => {
    const f = await field(
      { ...GOOD, due_date: { found: false, value: '2025-10-14', evidence: 'Due Date: 2025-10-14', reason: 'Unsure' } },
      'due_date',
    );
    expect(f).toMatchObject({ isGap: true, rawValue: null, evidenceQuote: null, gapReason: 'Unsure' });
  });

  it('uses a default reason when the model gives none for a null value', async () => {
    const f = await field({ ...GOOD, due_date: { found: false, value: '', evidence: '', reason: '' } }, 'due_date');
    expect(f.gapReason).toBe('Not found in document');
  });

  it('turns a value without evidence into a gap', async () => {
    const f = await field({ ...GOOD, due_date: { found: true, value: '2025-10-14', evidence: '  ', reason: '' } }, 'due_date');
    expect(f).toMatchObject({ isGap: true, gapReason: 'No evidence quote provided' });
  });

  it('turns an unnormalizable value into a gap with the normalization reason', async () => {
    const text = `${INVOICE_TEXT}\nDue Date: upon receipt`;
    const output = { ...GOOD, due_date: { found: true, value: 'upon receipt', evidence: 'Due Date: upon receipt', reason: '' } };
    const f = (await run(modelReturning(output), text)).fields.find((x) => x.field === 'due_date')!;
    expect(f.isGap).toBe(true);
    expect(f.gapReason).toMatch(/not a recognized date/);
  });

  it('maps a provider failure to ExtractionError(llm_error) with the prompt', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error('socket hang up');
      },
    });
    const err = await run(model).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExtractionError);
    expect(err).toMatchObject({ kind: 'llm_error' });
    expect((err as ExtractionError).message).toContain('socket hang up');
    expect((err as ExtractionError).debug.prompt?.user).toContain(INVOICE_TEXT);
  });

  it('fails a call that outlives the timeout with ExtractionError(llm_error), and cancels the request', async () => {
    let requestSignal: AbortSignal | undefined;
    const err = await extractWithModel({
      text: INVOICE_TEXT,
      docType: 'invoice',
      model: hangingModel((s) => (requestSignal = s)),
      provider: 'test',
      modelId: 'test-model',
      timeoutMs: 50,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExtractionError);
    expect(err).toMatchObject({ kind: 'llm_error', message: 'LLM call timed out after 50 ms' });
    expect((err as ExtractionError).debug.prompt?.user).toContain(INVOICE_TEXT);
    expect(requestSignal?.aborted).toBe(true);
  });

  it("rethrows the caller's abort reason untouched and cancels the request", async () => {
    let requestSignal: AbortSignal | undefined;
    const controller = new AbortController();
    const reason = new Error('worker shutdown');
    const pending = extractWithModel({
      text: INVOICE_TEXT,
      docType: 'invoice',
      model: hangingModel((s) => (requestSignal = s)),
      provider: 'test',
      modelId: 'test-model',
      abortSignal: controller.signal,
    }).catch((e: unknown) => e);
    controller.abort(reason);
    expect(await pending).toBe(reason);
    expect(requestSignal?.aborted).toBe(true);
  });

  it('maps a non-JSON response to ExtractionError(invalid_response) with the raw text', async () => {
    const err = await run(modelReturningText('Sorry, I cannot help with that.')).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'invalid_response' });
    expect((err as ExtractionError).debug.rawResponse).toMatchObject({ text: 'Sorry, I cannot help with that.' });
  });

  it('maps a response missing a field to ExtractionError(invalid_response)', async () => {
    const { total_amount: _omitted, ...incomplete } = GOOD;
    const err = await run(modelReturning(incomplete)).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'invalid_response' });
  });
});

describe('extractDocument configuration', () => {
  it('fails with llm_not_configured when the API key is missing', async () => {
    const err = await extractDocument({
      text: INVOICE_TEXT,
      docType: 'invoice',
      config: { provider: 'anthropic', model: 'claude-x' },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExtractionError);
    expect(err).toMatchObject({ kind: 'llm_not_configured' });
    expect((err as ExtractionError).message).toMatch(/^LLM not configured: set LLM_API_KEY/);
  });

  it('fails with llm_not_configured when the model is missing', async () => {
    const err = await extractDocument({
      text: INVOICE_TEXT,
      docType: 'invoice',
      config: { provider: 'openai', model: '', apiKey: 'k' },
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'llm_not_configured' });
    expect((err as ExtractionError).message).toMatch(/LLM_MODEL/);
  });

  it('fails with llm_not_configured when openai-compatible has no base URL', async () => {
    const err = await extractDocument({
      text: INVOICE_TEXT,
      docType: 'invoice',
      config: { provider: 'openai-compatible', model: 'llama', apiKey: 'k' },
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'llm_not_configured' });
    expect((err as ExtractionError).message).toMatch(/LLM_BASE_URL/);
  });
});
