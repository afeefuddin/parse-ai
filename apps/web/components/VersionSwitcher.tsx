'use client';

import type { VersionSummaryDto } from '@parse/contracts';
import { useRouter } from 'next/navigation';
import { useId } from 'react';
import { STATUS_LABELS } from '../lib/format';
import { inputClass } from './ui';

export function versionHref(documentId: string, number: number, currentNumber: number): string {
  const base = `/documents/${encodeURIComponent(documentId)}`;
  return number === currentNumber ? base : `${base}?v=${number}`;
}

function versionOptionText(v: VersionSummaryDto, currentNumber: number): string {
  const status =
    v.status === 'superseded'
      ? v.supersededByVersion
        ? `superseded by version ${v.supersededByVersion}, not extracted`
        : 'superseded, not extracted'
      : STATUS_LABELS[v.status].toLowerCase();
  return `Version ${v.number}${v.number === currentNumber ? ' (current)' : ''}, ${status}`;
}

/** Every version, newest first, with its status; choosing an older one opens it read-only. */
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
  const router = useRouter();
  const id = useId();

  if (versions.length === 1) {
    return <p className="text-[13px] text-graphite">Version 1 · the only version</p>;
  }
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-[13px] font-semibold whitespace-nowrap text-ink">
        {versions.length} versions
      </label>
      <select
        id={id}
        value={viewingNumber}
        onChange={(e) =>
          router.push(versionHref(documentId, Number(e.target.value), currentNumber))
        }
        className={`${inputClass} w-auto max-w-[min(26rem,70vw)] py-1 text-[13px]`}
      >
        {versions.map((v) => (
          <option key={v.id} value={v.number}>
            {versionOptionText(v, currentNumber)}
          </option>
        ))}
      </select>
    </div>
  );
}
