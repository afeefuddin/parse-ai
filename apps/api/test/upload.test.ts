import { describe, expect, it } from 'vitest';
import { hasPdfSignature, isPdfType, titleFromFilename } from '../src/upload.js';

const bytes = (s: string) => Buffer.from(s, 'latin1');

describe('PDF checks', () => {
  it('accepts the %PDF- signature', () => {
    expect(hasPdfSignature(bytes('%PDF-1.7\n...'))).toBe(true);
  });

  it('rejects bytes that only contain the signature later', () => {
    expect(hasPdfSignature(bytes('<html>%PDF-'))).toBe(false);
  });

  it('rejects input shorter than the signature', () => {
    expect(hasPdfSignature(bytes('%PD'))).toBe(false);
  });

  it('accepts only the application/pdf content type', () => {
    expect(isPdfType('application/pdf')).toBe(true);
    expect(isPdfType('text/plain')).toBe(false);
  });
});

describe('titleFromFilename', () => {
  it('drops the extension', () => {
    expect(titleFromFilename('invoice-001.v2.pdf')).toBe('invoice-001.v2');
  });

  it('strips any client-supplied directory', () => {
    expect(titleFromFilename('C:\\Users\\me\\lease.pdf')).toBe('lease');
    expect(titleFromFilename('../../etc/report.pdf')).toBe('report');
  });

  it('falls back when nothing is left', () => {
    expect(titleFromFilename('.pdf')).toBe('Untitled document');
    expect(titleFromFilename('')).toBe('Untitled document');
  });

  it('caps the length to the contract maximum', () => {
    expect(titleFromFilename(`${'a'.repeat(300)}.pdf`)).toHaveLength(200);
  });
});
