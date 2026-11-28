import { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import multer from 'multer';
import { HttpError } from './errors.js';
import type { Storage } from './storage.js';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Room for the multipart boundaries and the few short text fields around the file. */
const MAX_REQUEST_BYTES = MAX_UPLOAD_BYTES + 64 * 1024;
const PDF_SIGNATURE = Buffer.from('%PDF-', 'latin1');
const TITLE_MAX = 200;

export const isPdfType = (mimetype: string) => mimetype === 'application/pdf';

/** The declared type alone proves nothing; the file must start with the PDF magic bytes too. */
export const hasPdfSignature = (head: Uint8Array) =>
  Buffer.from(head.buffer, head.byteOffset, head.byteLength).subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE);

const invalidFile = () => new HttpError(400, 'invalid_file', 'Only PDF files are accepted (application/pdf starting with %PDF-)');

/**
 * Multer storage engine that streams the file part straight to object storage under `key`. It reads only
 * the first bytes before deciding, so a non-PDF is rejected without being stored. Multer stops the stream at
 * the size limit and calls `_removeFile` for anything already written, so an oversized file never stays.
 */
function streamingPdfStorage(storage: Storage, key: string): multer.StorageEngine {
  return {
    _handleFile(_req, file, cb) {
      void (async () => {
        if (!isPdfType(file.mimetype)) throw invalidFile();
        const chunks = file.stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
        let head = Buffer.alloc(0);
        while (head.length < PDF_SIGNATURE.length) {
          const next = await chunks.next();
          if (next.done) break;
          head = Buffer.concat([head, next.value]);
        }
        if (!hasPdfSignature(head)) throw invalidFile();

        let size = head.length;
        const body = Readable.from(
          (async function* () {
            yield head;
            for (let next = await chunks.next(); !next.done; next = await chunks.next()) {
              size += next.value.length;
              yield next.value;
            }
          })(),
        );
        await storage.putStream(key, body, 'application/pdf');
        return { path: key, size };
      })().then(
        (info) => cb(null, info),
        (err: unknown) => cb(err as Error),
      );
    },
    _removeFile(_req, file, cb) {
      storage.remove(file.path).then(
        () => cb(null),
        (err: unknown) => cb(err as Error),
      );
    },
  };
}

export interface StoredPdf {
  key: string;
  size: number;
  originalName: string;
}

/**
 * Parses the multipart body, streaming the single `file` part to storage under `key`. Resolves once the
 * object is stored; text fields are on `req.body`. The caller removes the object if it then rejects the request.
 */
export async function receivePdf(req: Request, res: Response, storage: Storage, key: string): Promise<StoredPdf> {
  // An honest client declares its size up front: refuse before reading a byte.
  if (Number(req.get('content-length') ?? 0) > MAX_REQUEST_BYTES) throw fileTooLarge();
  const upload = multer({
    storage: streamingPdfStorage(storage, key),
    defParamCharset: 'utf8',
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5, fieldSize: 4 * 1024, parts: 6 },
  }).single('file');
  await new Promise<void>((resolve, reject) => upload(req, res, (err: unknown) => (err ? reject(err) : resolve())));
  if (!req.file) throw new HttpError(400, 'file_required', 'Multipart field "file" with a PDF is required');
  return { key, size: req.file.size, originalName: req.file.originalname };
}

export const fileTooLarge = () => new HttpError(413, 'file_too_large', `File exceeds the ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB limit`);

export function titleFromFilename(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? '';
  const stem = base.replace(/\.[^.]*$/, '').trim();
  return (stem || 'Untitled document').slice(0, TITLE_MAX);
}
