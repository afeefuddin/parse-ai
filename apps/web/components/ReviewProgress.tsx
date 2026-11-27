import type { Progress } from '@parse/contracts';
import { cx } from './ui';

const SEGMENTS = [
  { key: 'approved', label: 'approved', className: 'bg-approved' },
  { key: 'corrected', label: 'corrected', className: 'bg-corrected' },
  {
    key: 'carried_over',
    label: 'carried over',
    // Striped so carried-over reads differently from a fresh approval without relying on hue.
    className:
      'bg-[repeating-linear-gradient(90deg,var(--color-carried)_0_3px,var(--color-carried-tint)_3px_5px)]',
  },
  {
    key: 'pending',
    label: 'need review',
    className: 'bg-pending-tint shadow-[inset_0_0_0_1px_var(--color-pending)]',
  },
] as const;

export function progressDescription(progress: Progress): string {
  if (progress.total === 0) return 'No values yet';
  return SEGMENTS.filter((s) => progress[s.key] > 0)
    .map((s) => `${progress[s.key]} ${s.label}`)
    .join(', ');
}

/** One continuous bar on a neutral track; reviewed states fill from the left, the rest stays empty. */
export function ReviewProgress({
  progress,
  className,
}: {
  progress: Progress;
  className?: string;
}) {
  if (progress.total === 0) return null;
  return (
    <div
      role="img"
      aria-label={`Review progress: ${progressDescription(progress)} of ${progress.total} values`}
      className={cx('flex h-1.5 overflow-hidden rounded-full bg-rule', className)}
    >
      {SEGMENTS.filter((s) => s.key !== 'pending' && progress[s.key] > 0).map((s) => (
        <span
          key={s.key}
          className={cx('h-full', s.className)}
          style={{ width: `${(progress[s.key] / progress.total) * 100}%` }}
        />
      ))}
    </div>
  );
}
