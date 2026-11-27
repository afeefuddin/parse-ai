'use client';

import type { DocumentDetailDto, VersionDetailDto } from '@parse/contracts';
import Link from 'next/link';
import { errorMessage } from '../lib/api';
import { useRetry } from '../lib/queries';
import { versionHref } from './VersionSwitcher';
import { Button, cx } from './ui';

type Tone = 'info' | 'warn' | 'error';

const TONES: Record<Tone, string> = {
  info: 'border-rule-strong bg-sheet',
  warn: 'border-pending/50 bg-pending-tint',
  error: 'border-gap/50 bg-gap-tint',
};

function Banner({
  tone,
  title,
  children,
}: {
  tone: Tone;
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <div role="status" className={cx('mb-6 border-l-4 px-4 py-3 text-sm', TONES[tone])}>
      <p className="font-semibold">{title}</p>
      {children && <div className="mt-1 text-ink/90">{children}</div>}
    </div>
  );
}

const linkClass = 'font-medium underline underline-offset-2 hover:no-underline';

/** Explains, in one place, why this version looks the way it does and where to go instead. */
export function VersionBanner({
  doc,
  version,
}: {
  doc: DocumentDetailDto;
  version: VersionDetailDto;
}) {
  const retry = useRetry(doc.id);
  const current = doc.currentVersion;
  const isCurrent = version.number === current.number;
  const href = (n: number) => versionHref(doc.id, n, current.number);
  const previousExtracted = doc.versions.find(
    (v) => v.number < version.number && v.status === 'extracted',
  );

  if (version.status === 'superseded') {
    const by = version.supersededByVersion;
    return (
      <Banner tone="info" title={`Extraction didn't run for version ${version.number}`}>
        {by ? (
          <>
            Version {by} was uploaded before it finished, so the newer version was extracted
            instead.{' '}
          </>
        ) : null}
        {by && (
          <Link href={href(by)} className={linkClass}>
            View version {by}
          </Link>
        )}
      </Banner>
    );
  }

  if (version.status === 'failed') {
    return (
      <Banner tone="error" title={`Extraction of version ${version.number} failed`}>
        <p>{version.failureReason ?? 'No reason was recorded.'}</p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {isCurrent && (
            <Button
              size="sm"
              variant="primary"
              disabled={retry.isPending}
              onClick={() => retry.mutate()}
            >
              {retry.isPending ? 'Retrying…' : 'Retry extraction'}
            </Button>
          )}
          {previousExtracted && (
            <Link href={href(previousExtracted.number)} className={linkClass}>
              View version {previousExtracted.number}, the last extracted version
            </Link>
          )}
        </div>
        {retry.isError && <p className="mt-2 font-medium text-gap">{errorMessage(retry.error)}</p>}
      </Banner>
    );
  }

  if (version.status === 'queued' || version.status === 'extracting') {
    const what =
      version.status === 'queued'
        ? `Version ${version.number} is waiting for an extraction worker.`
        : `Reading version ${version.number} and matching each value to a quote in its text.`;
    return (
      <Banner
        tone="warn"
        title={version.status === 'queued' ? 'Queued for extraction' : 'Extracting values'}
      >
        <p>
          {what} This page updates on its own.
          {previousExtracted && (
            <>
              {' '}
              Meanwhile you can{' '}
              <Link href={href(previousExtracted.number)} className={linkClass}>
                view the reviewed values of version {previousExtracted.number}
              </Link>
              .
            </>
          )}
        </p>
      </Banner>
    );
  }

  if (!isCurrent) {
    return (
      <Banner tone="info" title={`Viewing version ${version.number}, an earlier version`}>
        It is read-only: its text and reviews are shown as they were.{' '}
        <Link href={href(current.number)} className={linkClass}>
          Go to version {current.number}, the current one
        </Link>
      </Banner>
    );
  }

  return null;
}
