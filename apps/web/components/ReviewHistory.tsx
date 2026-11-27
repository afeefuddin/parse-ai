import type { FieldType, ReviewDto } from '@parse/contracts';
import { formatNormalized, formatTimestamp } from '../lib/format';

export function describeReview(review: ReviewDto, type: FieldType): string {
  if (review.action === 'approved') return 'Approved';
  const value = formatNormalized(type, review.correctedNormalized) ?? review.correctedRaw;
  return value ? `Corrected to ${value}` : 'Corrected';
}

/** Every review, newest first: the append-only trail behind the current state. */
export function ReviewHistory({
  reviews,
  fieldType,
}: {
  reviews: readonly ReviewDto[];
  fieldType: FieldType;
}) {
  if (reviews.length === 0) return null;
  return (
    <details className="group mt-3 text-[13px]">
      <summary className="inline-flex cursor-pointer items-center gap-1 text-graphite select-none hover:text-ink">
        <span
          aria-hidden="true"
          className="inline-block transition-transform duration-150 group-open:rotate-90"
        >
          ›
        </span>
        Review history ({reviews.length})
      </summary>
      <ol className="mt-2 space-y-2 border-l border-rule pl-3">
        {[...reviews].reverse().map((r) => (
          <li key={r.id}>
            <span className="font-medium">{describeReview(r, fieldType)}</span>
            <span className="text-graphite">
              {' '}
              ·{' '}
              {r.origin === 'carried_over'
                ? `carried over from version ${r.carriedFromVersion ?? '?'}`
                : 'by reviewer'}{' '}
              · <time dateTime={r.createdAt}>{formatTimestamp(r.createdAt)}</time>
            </span>
            {r.note && <p className="mt-0.5 text-ink/80 italic">“{r.note}”</p>}
          </li>
        ))}
      </ol>
    </details>
  );
}
