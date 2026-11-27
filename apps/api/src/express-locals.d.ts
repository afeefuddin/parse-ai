import type { Logger } from 'pino';

declare global {
  namespace Express {
    interface Locals {
      requestId: string;
      /** Request-scoped child logger carrying the request id. */
      log: Logger;
    }
  }
}
