import type { ValueState, VersionStatus } from '@parse/contracts';
import { STATUS_LABELS } from '../lib/format';
import { cx } from './ui';

const STATUS_STYLES: Record<VersionStatus, string> = {
  queued: 'bg-superseded-tint text-ink',
  extracting: 'bg-superseded-tint text-ink',
  extracted: 'bg-sheet text-graphite border border-rule',
  failed: 'bg-gap-tint text-gap',
  superseded: 'bg-superseded-tint text-superseded italic',
};

/** Extraction status of a version. Queued/extracting carry a slow pulse so "still working" is visible at a glance. */
export function StatusBadge({ status, className }: { status: VersionStatus; className?: string }) {
  const moving = status === 'queued' || status === 'extracting';
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-[3px] px-1.5 py-0.5 text-xs font-medium whitespace-nowrap',
        STATUS_STYLES[status],
        className,
      )}
    >
      {moving && (
        <span
          aria-hidden="true"
          className={cx(
            'size-1.5 rounded-full bg-ink',
            status === 'extracting' ? 'pulse-dot' : 'opacity-40',
          )}
        />
      )}
      {status === 'failed' && <span aria-hidden="true">!</span>}
      {STATUS_LABELS[status]}
    </span>
  );
}

export const VALUE_STATE_LABELS: Record<ValueState, string> = {
  pending: 'Needs review',
  approved: 'Approved',
  corrected: 'Corrected',
  carried_over: 'Carried over',
};

const VALUE_STATE_STYLES: Record<ValueState, string> = {
  pending: 'bg-pending-tint text-pending',
  approved: 'bg-approved-tint text-approved',
  corrected: 'bg-corrected-tint text-corrected',
  carried_over: 'bg-carried-tint text-carried',
};

/** Glyphs give each state a shape as well as a colour. */
export const VALUE_STATE_GLYPHS: Record<ValueState, string> = {
  pending: '○',
  approved: '✓',
  corrected: '✎',
  carried_over: '↻',
};

export function ValueStateBadge({ state, gap }: { state: ValueState; gap: boolean }) {
  const label = state === 'pending' && gap ? 'Missing · needs review' : VALUE_STATE_LABELS[state];
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-[3px] px-1.5 py-0.5 text-xs font-semibold whitespace-nowrap',
        state === 'pending' && gap ? 'bg-gap-tint text-gap' : VALUE_STATE_STYLES[state],
      )}
    >
      <span aria-hidden="true">{VALUE_STATE_GLYPHS[state]}</span>
      {label}
    </span>
  );
}
