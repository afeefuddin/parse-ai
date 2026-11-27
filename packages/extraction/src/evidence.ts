/** Collapse all whitespace runs to a single space and trim. Used for evidence comparison. */
export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Whitespace-collapsed verbatim match; returns raw offsets into `text`, or null if not found/empty.
 * Only whitespace is normalized (case and punctuation are significant), so a quote that the model
 * paraphrased or invented does not match. When the quote occurs several times the first occurrence
 * wins: the quote itself is the evidence, so any occurrence is equally valid, and first is stable.
 */
export function locateEvidence(text: string, quote: string): { start: number; end: number } | null {
  const needle = collapseWhitespace(quote);
  if (needle === '') return null;

  // collapsed[i] came from text[rawIndex[i]]; a collapsed space maps to the first char of its run.
  let collapsed = '';
  const rawIndex: number[] = [];
  let inWhitespace = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (/\s/.test(ch)) {
      if (!inWhitespace && collapsed !== '') {
        collapsed += ' ';
        rawIndex.push(i);
      }
      inWhitespace = true;
    } else {
      collapsed += ch;
      rawIndex.push(i);
      inWhitespace = false;
    }
  }

  const at = collapsed.indexOf(needle);
  if (at === -1) return null;
  const start = rawIndex[at];
  const last = rawIndex[at + needle.length - 1];
  if (start === undefined || last === undefined) return null;
  return { start, end: last + 1 };
}
