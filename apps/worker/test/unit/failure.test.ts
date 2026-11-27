import { ExtractionError } from '@parse/extraction';
import { describe, expect, it } from 'vitest';
import { describeFailure } from '../../src/failure.js';

describe('describeFailure', () => {
  it('explains a missing LLM configuration', () => {
    const failure = describeFailure('extract', new ExtractionError('llm_not_configured', 'LLM_API_KEY is empty'));
    expect(failure.reason).toBe('LLM not configured: LLM_API_KEY is empty');
  });

  it('explains LLM request and response failures', () => {
    expect(describeFailure('extract', new ExtractionError('llm_error', '429 rate limited')).reason).toBe(
      'LLM request failed: 429 rate limited',
    );
    expect(describeFailure('extract', new ExtractionError('invalid_response', 'missing field')).reason).toBe(
      'LLM returned an invalid response: missing field',
    );
  });

  it('keeps the prompt and raw response of an ExtractionError for the run log', () => {
    const prompt = { system: 's', user: 'u' };
    const failure = describeFailure('extract', new ExtractionError('invalid_response', 'bad', { prompt, rawResponse: { x: 1 } }));
    expect(failure.debug).toEqual({ prompt, rawResponse: { x: 1 } });
  });

  it('attributes any error thrown while parsing to the PDF', () => {
    expect(describeFailure('parse', new Error('Invalid PDF structure')).reason).toBe(
      'PDF could not be parsed: Invalid PDF structure',
    );
    expect(describeFailure('extract', new ExtractionError('pdf_parse', 'no text layer')).reason).toBe(
      'PDF could not be parsed: no text layer',
    );
  });

  it('attributes storage errors to reading the PDF', () => {
    expect(describeFailure('storage', new Error('NoSuchKey')).reason).toBe('Could not read the PDF from storage: NoSuchKey');
  });

  it('describes non-Error throwables without crashing', () => {
    expect(describeFailure('extract', 'boom').reason).toBe('Unexpected extraction error: boom');
  });
});
