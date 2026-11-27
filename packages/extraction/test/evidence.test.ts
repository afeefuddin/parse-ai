import { describe, expect, it } from 'vitest';
import { collapseWhitespace, locateEvidence, parsePdf } from '../src/index.js';
import { readFixture } from './fixtures.js';

describe('collapseWhitespace', () => {
  it('collapses spaces, tabs and newlines into single spaces and trims', () => {
    expect(collapseWhitespace('  Total Due:\t\t $5,230.29 \n\n next ')).toBe('Total Due: $5,230.29 next');
  });

  it('leaves case and punctuation untouched', () => {
    expect(collapseWhitespace('Net  30.')).toBe('Net 30.');
  });
});

describe('locateEvidence', () => {
  const text = 'Header\nSubtotal:       $4,815.00\nTotal Due:      $5,230.29\nThanks';

  it('matches a quote across padding spaces and returns raw offsets into the original text', () => {
    const loc = locateEvidence(text, 'Total Due: $5,230.29');
    expect(loc).not.toBeNull();
    expect(text.slice(loc!.start, loc!.end)).toBe('Total Due:      $5,230.29');
  });

  it('matches a quote that spans a line break in the document', () => {
    const doc = 'term of this Lease shall be twenty-four (24)\nmonths, commencing';
    const loc = locateEvidence(doc, 'twenty-four (24) months');
    expect(doc.slice(loc!.start, loc!.end)).toBe('twenty-four (24)\nmonths');
  });

  it('tolerates extra whitespace inside and around the quote', () => {
    const loc = locateEvidence(text, '  Total   Due:\n$5,230.29 ');
    expect(text.slice(loc!.start, loc!.end)).toBe('Total Due:      $5,230.29');
  });

  it('is case-sensitive', () => {
    expect(locateEvidence(text, 'total due: $5,230.29')).toBeNull();
  });

  it('is punctuation-sensitive', () => {
    expect(locateEvidence(text, 'Total Due $5,230.29')).toBeNull();
  });

  it('rejects a fabricated quote', () => {
    expect(locateEvidence(text, 'Total Due: $5,320.29')).toBeNull();
  });

  it('returns null for empty or whitespace-only quotes', () => {
    expect(locateEvidence(text, '')).toBeNull();
    expect(locateEvidence(text, ' \n\t ')).toBeNull();
  });

  it('returns the first occurrence when the quote appears more than once', () => {
    const doc = 'Issue Date: 2025-09-14\nlater: issued on 2025-09-14 again';
    const loc = locateEvidence(doc, '2025-09-14');
    expect(loc).toEqual({ start: 12, end: 22 });
  });

  it('handles leading whitespace in the document', () => {
    const doc = '\n\n   Total  Due: $1';
    const loc = locateEvidence(doc, 'Total Due: $1');
    expect(doc.slice(loc!.start, loc!.end)).toBe('Total  Due: $1');
  });

  it('finds v1 evidence in the v1 PDF text but not in the revised v2 text', async () => {
    const v1 = await parsePdf(await readFixture('invoiceV1'));
    const v2 = await parsePdf(await readFixture('invoiceV2'));
    expect(locateEvidence(v1, 'Total Due: $5,230.29')).not.toBeNull();
    expect(locateEvidence(v2, 'Total Due: $5,230.29')).toBeNull();
    expect(locateEvidence(v2, 'Total Due: $6,126.45')).not.toBeNull();
  });
});
