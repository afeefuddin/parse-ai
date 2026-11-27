import type { ApiErrorBody } from '@parse/contracts';

/** Thrown by handlers; the error middleware turns it into an ApiErrorBody with this status. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }

  toBody(): ApiErrorBody {
    return { error: { code: this.code, message: this.message, ...(this.details === undefined ? {} : { details: this.details }) } };
  }
}

export const notFound = (what: string) => new HttpError(404, 'not_found', `${what} not found`);
