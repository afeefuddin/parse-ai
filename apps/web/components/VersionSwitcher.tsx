import type { VersionSummaryDto } from '@parse/contracts';
import Link from 'next/link';
import { STATUS_LABELS } from '../lib/format';
import { cx } from './ui';

export function versionHref(documentId: string, number: number, currentNumber: number): string {
  const base = `/documents/${encodeURIComponent(documentId)}`;
  return number === currentNumber ? base : `${base}?v=${number}`;
}

export function versionStatusText(v: VersionSummaryDto): string {
  if (v.status === 'superseded') {
    return v.supersededByVersion
      ? `Superseded by version ${v.supersededByVersion}, not extracted`
      : "Superseded — extraction didn't run";
  }
  return STATUS_LABELS[v.status];
}

/** Every version, newest first, with its status; old versions open read-only. */
export function VersionSwitcher({
  documentId,
  versions,
  viewingNumber,
  currentNumber,
}: {
  documentId: string;
  versions: readonly VersionSummaryDto[];
  viewingNumber: number;
  currentNumber: number;
}) {
  if (versions.length === 1) {
    return <p className="text-[13px] text-graphite">Version 1 · the only version</p>;
  }
  return (
    <nav aria-labelledby="versions-heading" className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h2 id="versions-heading" className="text-[13px] font-semibold text-ink">
        {versions.length} {versions.length === 1 ? 'version' : 'versions'}
      </h2>
      <ol className="flex flex-wrap gap-2">
        {versions.map((v) => {
          const viewing = v.number === viewingNumber;
          return (
            <li key={v.id}>
              <Link
                href={versionHref(documentId, v.number, currentNumber)}
                aria-current={viewing ? 'page' : undefined}
                className={cx(
                  'flex items-baseline gap-2 rounded-[3px] border px-2.5 py-1 text-[13px] transition-colors duration-150',
                  viewing
                    ? 'border-ink bg-ink text-sheet'
                    : 'border-rule bg-sheet text-ink hover:border-ink',
                )}
              >
                <span className="font-semibold tabular-nums">Version {v.number}</span>
                <span
                  className={
                    viewing ? 'text-sheet/80' : v.status === 'failed' ? 'text-gap' : 'text-graphite'
                  }
                >
                  {v.number === currentNumber ? 'Current · ' : ''}
                  {versionStatusText(v)}
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
