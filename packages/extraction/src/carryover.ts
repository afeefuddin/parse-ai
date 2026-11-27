import type { NormalizedValue } from '@parse/contracts';
import { collapseWhitespace } from './evidence.js';
import type { ComparableValue } from './types.js';

/**
 * unchanged ⇔ (both non-gap, collapsed quotes equal, normalized values deep-equal)
 *           or (both gaps with equal gapReason). Missing from base ⇒ 'new'. Else 'changed'.
 */
export function compareToBase(base: ComparableValue | undefined, next: ComparableValue): 'new' | 'unchanged' | 'changed' {
  if (!base) return 'new';
  if (base.isGap && next.isGap) return base.gapReason === next.gapReason ? 'unchanged' : 'changed';
  if (base.isGap || next.isGap) return 'changed';
  const sameQuote = collapseWhitespace(base.evidenceQuote ?? '') === collapseWhitespace(next.evidenceQuote ?? '');
  return sameQuote && sameNormalized(base.normalizedValue, next.normalizedValue) ? 'unchanged' : 'changed';
}

function sameNormalized(a: NormalizedValue | null, b: NormalizedValue | null): boolean {
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    return a.amount === b.amount && a.currency === b.currency;
  }
  return a === b;
}
