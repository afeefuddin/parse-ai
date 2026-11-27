import { describe, expect, it } from 'vitest';
import { isPdf, titleFromFilename } from '../src/upload.js';

const bytes = (s: string) => Buffer.from(s, 'latin1');

describe('isPdf', () => {
  it('accepts application/pdf with the %PDF- signature', () => {
    expect(isPdf('application/pdf', bytes('%PDF-1.7\n...'))).toBe(true);
  });

  it('rejects a PDF mimetype whose bytes are not a PDF', () => {
    expect(isPdf('application/pdf', bytes('<html>%PDF-'))).toBe(false);
  });

  it('rejects real PDF bytes declared with another mimetype', () => {
    expect(isPdf('text/plain', bytes('%PDF-1.7'))).toBe(false);
  });

  it('rejects input shorter than the signature', () => {
    expect(isPdf('application/pdf', bytes('%PD'))).toBe(false);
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
