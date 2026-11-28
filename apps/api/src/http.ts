import type { Request } from 'express';
import { HttpError } from './errors.js';

/** HTML forms send empty strings for untouched optional inputs; treat them as absent. */
export function multipartFields(req: Request): Record<string, string> {
  const body = (req.body ?? {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(body).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].trim() !== ''));
}

export function validationError(issues: readonly { path: PropertyKey[]; message: string }[]): HttpError {
  return new HttpError(
    400,
    'validation_error',
    'Request validation failed',
    issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
  );
}

export function parseVersionNumber(raw: string): number {
  const n = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'validation_error', 'Version number must be a positive integer');
  return n;
}
