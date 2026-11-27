import { extractText, getDocumentProxy } from 'unpdf';
import { ExtractionError } from './errors.js';

/** Extract plain text from PDF bytes. Throws ExtractionError('pdf_parse') on unreadable/empty PDFs. */
export async function parsePdf(bytes: Uint8Array): Promise<string> {
  let text: string;
  try {
    // pdf.js transfers the buffer to its worker, which would detach the caller's bytes; hand it a copy.
    const pdf = await getDocumentProxy(bytes.slice());
    try {
      ({ text } = await extractText(pdf, { mergePages: true }));
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch (err) {
    throw new ExtractionError('pdf_parse', `Could not read PDF: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (text.trim() === '') {
    throw new ExtractionError('pdf_parse', 'PDF has no extractable text (it may be scanned or image-only)');
  }
  return text;
}
