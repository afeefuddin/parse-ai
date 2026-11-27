import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import multer from 'multer';
import { HttpError } from './errors.js';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const PDF_SIGNATURE = Buffer.from('%PDF-', 'latin1');
const TITLE_MAX = 200;

/** Single `file` part kept in memory; every other limit is tight because only a few short text fields are expected. */
const singleFile = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8',
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5, fieldSize: 4 * 1024, parts: 6 },
}).single('file');

/** Parses the multipart body in-handler (rather than as route middleware) so route param typing stays intact. */
export function receiveUpload(req: Request, res: Response): Promise<void> {
  return new Promise((resolve, reject) => singleFile(req, res, (err: unknown) => (err ? reject(err) : resolve())));
}

/** The declared type alone proves nothing; require the PDF magic bytes too. */
export function isPdf(mimetype: string, bytes: Uint8Array): boolean {
  return mimetype === 'application/pdf' && Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).subarray(0, 5).equals(PDF_SIGNATURE);
}

export function titleFromFilename(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? '';
  const stem = base.replace(/\.[^.]*$/, '').trim();
  return (stem || 'Untitled document').slice(0, TITLE_MAX);
}

export interface ValidPdf {
  bytes: Buffer;
  sha256: string;
  originalName: string;
}

export function requirePdf(file: Express.Multer.File | undefined): ValidPdf {
  if (!file) throw new HttpError(400, 'file_required', 'Multipart field "file" with a PDF is required');
  if (!isPdf(file.mimetype, file.buffer)) {
    throw new HttpError(400, 'invalid_file', 'Only PDF files are accepted (application/pdf starting with %PDF-)');
  }
  return {
    bytes: file.buffer,
    sha256: createHash('sha256').update(file.buffer).digest('hex'),
    originalName: file.originalname,
  };
}
