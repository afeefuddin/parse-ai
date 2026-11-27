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
      ? `Superseded by v${v.supersededByVersion} — extraction didn't run`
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
  return (
    <nav aria-label="Versions">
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
                  viewing ? 'border-ink bg-ink text-sheet' : 'border-rule bg-sheet text-ink hover:border-ink',
                )}
              >
                <span className="font-semibold tabular-nums">v{v.number}</span>
                <span className={viewing ? 'text-sheet/80' : v.status === 'failed' ? 'text-gap' : 'text-graphite'}>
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
