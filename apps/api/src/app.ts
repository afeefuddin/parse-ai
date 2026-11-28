import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import multer from 'multer';
import type { Logger } from 'pino';
import type { PrismaClient } from '@parse/db';
import { HttpError } from './errors.js';
import type { ExtractionQueue } from './queue.js';
import { documentsRouter } from './routes/documents.js';
import { valuesRouter } from './routes/values.js';
import type { Storage } from './storage.js';
import { fileTooLarge } from './upload.js';

export interface AppDeps {
  prisma: PrismaClient;
  storage: Storage;
  queue: ExtractionQueue;
  logger: Logger;
  /** Browser origins allowed to call the API. Empty: any origin on the API's own host (localhost, LAN, Tailscale). */
  corsOrigins?: readonly string[];
}

const REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

function requestContext(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    const requestId = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    const started = process.hrtime.bigint();
    res.locals.requestId = requestId;
    res.locals.log = logger.child({ reqId: requestId });
    res.setHeader('x-request-id', requestId);
    res.on('finish', () => {
      res.locals.log.info(
        {
          method: req.method,
          // originalUrl survives router mounting; the query string is dropped to keep logs free of input values.
          path: req.originalUrl.split('?')[0],
          status: res.statusCode,
          durationMs: Number(process.hrtime.bigint() - started) / 1e6,
        },
        'request',
      );
    });
    next();
  };
}

/**
 * The web app calls the API straight from the browser, so the API answers CORS itself. There are no cookies
 * or credentials, so CORS only decides which pages may read responses and send JSON.
 */
function cors(allowed: readonly string[]): RequestHandler {
  return (req, res, next) => {
    const origin = req.get('origin');
    if (origin && isAllowedOrigin(origin, req.hostname, allowed)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-expose-headers', 'x-request-id');
      res.vary('origin');
      if (req.method === 'OPTIONS') {
        res.setHeader('access-control-allow-methods', 'GET, POST');
        res.setHeader('access-control-allow-headers', 'content-type, x-request-id');
        res.setHeader('access-control-max-age', '600');
        res.status(204).end();
        return;
      }
    }
    next();
  };
}

export function isAllowedOrigin(origin: string, apiHost: string, allowed: readonly string[]): boolean {
  if (allowed.length > 0) return allowed.includes(origin);
  try {
    return new URL(origin).hostname === apiHost;
  } catch {
    return false;
  }
}

/** Body-parser errors carry an HTTP status and a `type` discriminator. */
function isBodyParserError(err: unknown): err is { status: number; type: string } {
  return typeof err === 'object' && err !== null && 'type' in err && 'status' in err && typeof err.status === 'number';
}

function toHttpError(err: unknown): HttpError | null {
  if (err instanceof HttpError) return err;
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return fileTooLarge();
    }
    return new HttpError(400, 'invalid_upload', err.message, { code: err.code, field: err.field });
  }
  if (isBodyParserError(err)) {
    if (err.type === 'entity.too.large') return new HttpError(413, 'body_too_large', 'Request body too large');
    if (err.status >= 400 && err.status < 500) return new HttpError(400, 'invalid_body', 'Malformed request body');
  }
  return null;
}

const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const known = toHttpError(err);
  if (known) {
    if (known.status >= 500) res.locals.log.error({ err }, 'request failed');
    res.status(known.status).json(known.toBody());
    return;
  }
  // Internals stay in the log; clients get a generic body.
  res.locals.log.error({ err }, 'unhandled error');
  res.status(500).json(new HttpError(500, 'internal_error', 'Internal server error').toBody());
};

export function createApp(deps: AppDeps): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('query parser', 'simple');

  app.use(requestContext(deps.logger));
  app.use(cors(deps.corsOrigins ?? []));
  app.use((_req, res, next) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('cache-control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '16kb' }));

  app.get('/healthz', async (_req, res) => {
    try {
      await deps.prisma.$queryRaw`SELECT 1`;
      res.json({ status: 'ok' });
    } catch (err) {
      res.locals.log.error({ err }, 'health check failed');
      res.status(503).json(new HttpError(503, 'unhealthy', 'Database unreachable').toBody());
    }
  });

  app.use('/documents', documentsRouter(deps));
  app.use('/values', valuesRouter(deps));

  app.use((req, _res, next) => next(new HttpError(404, 'not_found', `No route for ${req.method} ${req.path}`)));
  app.use(errorHandler);
  return app;
}
