'use client';

import type { DocumentDetailDto, VersionDetailDto } from '@parse/contracts';
import Link from 'next/link';
import { useMemo, useRef, useState } from 'react';
import { ApiError, errorMessage } from '../lib/api';
import { DOCUMENT_TYPE_LABELS, STATUS_LABELS, isInFlight, reviewedSummary } from '../lib/format';
import { useDocument, useVersion } from '../lib/queries';
import { useAnnounceTransitions } from './Announcer';
import { ReviewProgress } from './ReviewProgress';
import { ReviewWorkbench } from './ReviewWorkbench';
import { StatusBadge } from './StatusBadge';
import { UploadVersionForm } from './UploadVersionForm';
import { VersionBanner } from './VersionBanner';
import { VersionSwitcher } from './VersionSwitcher';
import { Button, Skeleton, cx } from './ui';

export function DocumentDetail({
  id,
  requestedVersion,
}: {
  id: string;
  requestedVersion: number | null;
}) {
  const docQuery = useDocument(id);
  const current = docQuery.data?.currentVersion;
  const viewingOld =
    current !== undefined && requestedVersion !== null && requestedVersion !== current.number;
  const versionQuery = useVersion(id, viewingOld ? requestedVersion : null);
  const version = viewingOld ? versionQuery.data : current;

  const transitions = useMemo(
    () =>
      version
        ? [
            {
              key: version.id,
              status: version.status,
              message: `Version ${version.number}: ${STATUS_LABELS[version.status].toLowerCase()}.`,
            },
          ]
        : [],
    [version],
  );
  useAnnounceTransitions(transitions);

  if (docQuery.isPending) return <DetailSkeleton />;
  // A failed background refetch keeps the cached page (and any open correction) mounted.
  if (!docQuery.data)
    return (
      <LoadError error={docQuery.error} onRetry={() => void docQuery.refetch()} what="document" />
    );
  if (viewingOld && versionQuery.isError && !versionQuery.data) {
    return (
      <LoadError
        error={versionQuery.error}
        onRetry={() => void versionQuery.refetch()}
        what={`version ${requestedVersion}`}
        documentId={id}
      />
    );
  }
  if (!version) return <DetailSkeleton />;

  return (
    // On wide screens the page is exactly one viewport tall (below the 3rem nav and 2rem top padding): the
    // header stays put, the values column scrolls on its own and the document text never moves.
    <div className="pb-16 lg:flex lg:h-[calc(100dvh-5rem)] lg:flex-col lg:pb-0">
      <title>{`${docQuery.data.title} · parse.ai`}</title>
      <div className="lg:shrink-0">
        <DocumentHeader doc={docQuery.data} version={version} />
        <VersionBanner doc={docQuery.data} version={version} />
      </div>
      {version.values.length > 0 ? (
        <ReviewWorkbench key={version.id} documentId={id} version={version} />
      ) : isInFlight(version.status) ? (
        <ValuesPlaceholder />
      ) : version.status === 'extracted' ? (
        <p className="text-sm text-graphite">This version has no extracted values.</p>
      ) : null}
    </div>
  );
}

function DocumentHeader({ doc, version }: { doc: DocumentDetailDto; version: VersionDetailDto }) {
  const [uploading, setUploading] = useState(false);
  const uploadButton = useRef<HTMLButtonElement>(null);
  const pendingGaps = version.values.filter((v) => v.state === 'pending' && v.isGap).length;
  const hasValues = version.progress.total > 0;
  const isCurrent = version.number === doc.currentVersion.number;

  function closeUpload() {
    setUploading(false);
    requestAnimationFrame(() => uploadButton.current?.focus());
  }

  return (
    <header className="mb-3">
      <Link href="/" className="text-[13px] text-graphite hover:text-ink hover:underline">
        ← All documents
      </Link>
      <div className="mt-1 flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <h1 className="text-xl leading-tight font-semibold tracking-tight">{doc.title}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-graphite">
            {DOCUMENT_TYPE_LABELS[doc.type]}
            <StatusBadge status={version.status} />
            {!isCurrent && (
              <span className="font-medium text-ink">Read-only: an earlier version</span>
            )}
          </p>
        </div>
        {!uploading && (
          <Button ref={uploadButton} size="sm" onClick={() => setUploading(true)}>
            Upload new version
          </Button>
        )}
      </div>
      {uploading && <UploadVersionForm documentId={doc.id} onDone={closeUpload} />}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        {hasValues ? (
          <div className="flex min-w-0 items-center gap-3">
            <ReviewProgress progress={version.progress} className="w-32 shrink-0" />
            <p
              className={cx(
                'text-sm',
                version.progress.pending > 0 ? 'font-semibold text-pending' : 'text-approved',
              )}
            >
              {reviewedSummary(version.progress)}
              {pendingGaps > 0 && (
                <span className="font-normal text-gap"> · {pendingGaps} missing</span>
              )}
              {version.progress.carried_over > 0 && (
                <span className="font-normal text-graphite">
                  {' '}
                  · {version.progress.carried_over} carried over
                </span>
              )}
            </p>
          </div>
        ) : (
          <span />
        )}
        <VersionSwitcher
          documentId={doc.id}
          versions={doc.versions}
          viewingNumber={version.number}
          currentNumber={doc.currentVersion.number}
        />
      </div>
    </header>
  );
}

function LoadError({
  error,
  onRetry,
  what,
  documentId,
}: {
  error: unknown;
  onRetry: () => void;
  what: string;
  documentId?: string;
}) {
  const notFound = error instanceof ApiError && error.status === 404;
  return (
    <div role="alert" className="border border-gap/40 bg-gap-tint p-5">
      <h1 className="font-semibold text-gap">
        {notFound ? `This ${what} doesn't exist` : `The ${what} could not be loaded`}
      </h1>
      <p className="mt-1 text-sm">
        {notFound ? 'It may have been removed, or the link is wrong.' : errorMessage(error)}
      </p>
      <div className="mt-3 flex items-center gap-4 text-sm">
        {!notFound && <Button onClick={onRetry}>Try again</Button>}
        {documentId ? (
          <Link
            href={`/documents/${encodeURIComponent(documentId)}`}
            className="underline underline-offset-2"
          >
            Go to the current version
          </Link>
        ) : (
          <Link href="/" className="underline underline-offset-2">
            Back to all documents
          </Link>
        )}
      </div>
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div role="status" aria-label="Loading document">
      <Skeleton className="h-8 w-80 max-w-full" />
      <Skeleton className="mt-3 h-5 w-64 max-w-full" />
      <Skeleton className="mt-6 h-2 w-full max-w-xl" />
      <ValuesPlaceholder />
    </div>
  );
}

function ValuesPlaceholder() {
  return (
    <div aria-hidden="true" className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div className="space-y-3">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="border border-rule bg-sheet p-4">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="mt-3 h-7 w-44" />
            <Skeleton className="mt-3 h-4 w-full" />
          </div>
        ))}
      </div>
      <Skeleton className="h-80" />
    </div>
  );
}
