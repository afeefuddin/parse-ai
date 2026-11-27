import { describe, expect, it } from 'vitest';
import { ExtractionError, parsePdf } from '../src/index.js';
import { readFixture } from './fixtures.js';

describe('parsePdf', () => {
  it('extracts invoice v1 text with line breaks preserved', async () => {
    const text = await parsePdf(await readFixture('invoiceV1'));
    expect(text).toContain('Invoice Number: INV-2025-0847');
    expect(text).toMatch(/Issue Date: 2025-09-14\s*\n\s*Due Date: 2025-10-14/);
    expect(text).toMatch(/Total Due:\s+\$5,230\.29/);
  });

  it('extracts the revised invoice v2 text', async () => {
    const text = await parsePdf(await readFixture('invoiceV2'));
    expect(text).toContain('INVOICE (REVISED)');
    expect(text).toMatch(/Total Due:\s+\$6,126\.45/);
  });

  it('extracts the lease text', async () => {
    const text = await parsePdf(await readFixture('lease'));
    expect(text).toContain('Dana Okafor ("Tenant")');
    expect(text).toContain('commencing on March 1, 2025');
  });

  it('extracts the market report text', async () => {
    const text = await parsePdf(await readFixture('marketReport'));
    expect(text).toContain('Reporting Period: Q3 2025');
    expect(text).toContain('vacancy rate declined to 4.2%');
  });

  it('does not detach or mutate the caller buffer', async () => {
    const bytes = await readFixture('lease');
    const copy = bytes.slice();
    await parsePdf(bytes);
    expect(bytes).toEqual(copy);
  });

  it('throws ExtractionError(pdf_parse) for bytes that are not a PDF', async () => {
    const err = await parsePdf(new TextEncoder().encode('hello, not a pdf')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExtractionError);
    expect((err as ExtractionError).kind).toBe('pdf_parse');
  });

  it('throws ExtractionError(pdf_parse) for a PDF without any text', async () => {
    const err = await parsePdf(EMPTY_PDF).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExtractionError);
    expect((err as ExtractionError).kind).toBe('pdf_parse');
    expect((err as ExtractionError).message).toMatch(/no extractable text/i);
  });
});

const EMPTY_PDF = buildEmptyPdf();

/** Minimal valid one-page PDF with no content stream (xref offsets computed so pdf.js parses it cleanly). */
function buildEmptyPdf(): Uint8Array {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xrefAt = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}
