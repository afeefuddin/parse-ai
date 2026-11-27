export type ExtractionErrorKind = 'llm_not_configured' | 'llm_error' | 'invalid_response' | 'pdf_parse';

export class ExtractionError extends Error {
  constructor(
    public readonly kind: ExtractionErrorKind,
    message: string,
    public readonly debug: { prompt?: { system: string; user: string }; rawResponse?: unknown } = {},
  ) {
    super(message);
    this.name = 'ExtractionError';
  }
}
