/**
 * PUBLIC INTERFACE of @parse/extraction (pure: no DB, no Redis, no S3).
 * The worker and API build against these exports; keep signatures stable.
 */
export type { NormalizeResult, LlmConfig, ExtractedField, ExtractionOutcome, ComparableValue } from './types.js';
export { ExtractionError, type ExtractionErrorKind } from './errors.js';
export { parsePdf } from './pdf.js';
export { collapseWhitespace, locateEvidence } from './evidence.js';
export { normalizeValue } from './normalize.js';
export { llmConfigFromEnv } from './config.js';
export { compareToBase } from './carryover.js';
export { extractDocument } from './extract.js';
