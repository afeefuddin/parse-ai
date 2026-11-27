import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const DOCS = fileURLToPath(new URL('../../../fixtures/documents/', import.meta.url));

export const FIXTURES = {
  invoiceV1: 'invoice-001.pdf',
  invoiceV2: 'invoice-001.v2.pdf',
  lease: 'lease-excerpt-001.pdf',
  marketReport: 'market-report-excerpt-001.pdf',
} as const;

export async function readFixture(name: keyof typeof FIXTURES): Promise<Uint8Array> {
  return new Uint8Array(await readFile(DOCS + FIXTURES[name]));
}
