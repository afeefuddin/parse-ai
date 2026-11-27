import type { Progress } from '@parse/contracts';
import { cx } from './ui';

const SEGMENTS = [
  { key: 'approved', label: 'approved', className: 'bg-approved' },
  { key: 'corrected', label: 'corrected', className: 'bg-corrected' },
  {
    key: 'carried_over',
    label: 'carried over',
    // Striped so carried-over reads differently from a fresh approval without relying on hue.
    className: 'bg-[repeating-linear-gradient(90deg,var(--color-carried)_0_3px,var(--color-carried-tint)_3px_5px)]',
  },
  { key: 'pending', label: 'need review', className: 'bg-pending-tint shadow-[inset_0_0_0_1px_var(--color-pending)]' },
] as const;

export function progressDescription(progress: Progress): string {
  if (progress.total === 0) return 'No values yet';
  return SEGMENTS.filter((s) => progress[s.key] > 0)
    .map((s) => `${progress[s.key]} ${s.label}`)
    .join(', ');
}

/** Segmented bar: one cell per value, so a 5-field document reads as five things to sign off. */
export function ReviewProgress({ progress, className }: { progress: Progress; className?: string }) {
  if (progress.total === 0) return null;
  return (
    <div
      role="img"
      aria-label={`Review progress: ${progressDescription(progress)} of ${progress.total} values`}
      className={cx('flex h-2 gap-px', className)}
    >
      {SEGMENTS.flatMap((s) =>
        Array.from({ length: progress[s.key] }, (_, i) => (
          <span key={`${s.key}-${i}`} className={cx('h-full flex-1 first:rounded-l-[2px] last:rounded-r-[2px]', s.className)} />
        )),
      )}
    </div>
  );
}
