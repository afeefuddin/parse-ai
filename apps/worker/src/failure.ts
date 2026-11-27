import { ExtractionError } from '@parse/extraction';

/** Where in the pipeline an error was thrown; decides how the reason is phrased for the reviewer. */
export type Stage = 'storage' | 'parse' | 'extract';

export interface Failure {
  /** Human-readable; shown in the UI as the version's failureReason. */
  reason: string;
  /** Technical detail for the ExtractionRun row. */
  error: string;
  debug: { prompt?: { system: string; user: string }; rawResponse?: unknown };
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const EXTRACTION_PREFIX: Record<ExtractionError['kind'], string> = {
  llm_not_configured: 'LLM not configured',
  llm_error: 'LLM request failed',
  invalid_response: 'LLM returned an invalid response',
  pdf_parse: 'PDF could not be parsed',
};

const STAGE_PREFIX: Record<Stage, string> = {
  storage: 'Could not read the PDF from storage',
  parse: 'PDF could not be parsed',
  extract: 'Unexpected extraction error',
};

export function describeFailure(stage: Stage, err: unknown): Failure {
  const message = messageOf(err);
  if (err instanceof ExtractionError) {
    return { reason: `${EXTRACTION_PREFIX[err.kind]}: ${message}`, error: `${err.kind}: ${message}`, debug: err.debug };
  }
  const name = err instanceof Error ? err.name : typeof err;
  return { reason: `${STAGE_PREFIX[stage]}: ${message}`, error: `${stage}/${name}: ${message}`, debug: {} };
}
