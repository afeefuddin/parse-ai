'use client';

import type { DocumentSummaryDto } from '@parse/contracts';
import Link from 'next/link';
import { useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/api';
import {
  DOCUMENT_TYPE_LABELS,
  STATUS_LABELS,
  formatRelativeTime,
  formatTimestamp,
  needsReviewLabel,
} from '../lib/format';
import { useDocuments, useRetryAny } from '../lib/queries';
import { useAnnounceTransitions } from './Announcer';
import { ReviewProgress } from './ReviewProgress';
import { StatusBadge } from './StatusBadge';
import { UploadDocumentForm } from './UploadDocumentForm';
import { Button, Skeleton, useNow } from './ui';

function listSummary(docs: readonly DocumentSummaryDto[]): string {
  const pending = docs.reduce((n, d) => n + d.progress.pending, 0);
  const inFlight = docs.filter((d) => d.status === 'queued' || d.status === 'extracting').length;
  const failed = docs.filter((d) => d.status === 'failed').length;
  const parts = [
    pending === 0
      ? 'Nothing waiting for review'
      : `${pending} value${pending === 1 ? '' : 's'} to review`,
  ];
  if (inFlight > 0) parts.push(`${inFlight} extracting`);
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.join(' · ');
}

export function DocumentList() {
  const documents = useDocuments();
  const [uploading, setUploading] = useState(false);
  const uploadButton = useRef<HTMLButtonElement>(null);

  const transitions = useMemo(
    () =>
      (documents.data ?? []).map((d) => ({
        key: d.id,
        status: d.status,
        message: `${d.title}: ${STATUS_LABELS[d.status].toLowerCase()}.`,
      })),
    [documents.data],
  );
  useAnnounceTransitions(transitions);

  function closeUpload() {
    setUploading(false);
    requestAnimationFrame(() => uploadButton.current?.focus());
  }

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Documents</h1>
          {documents.data && documents.data.length > 0 && (
            <p className="mt-1 text-sm text-graphite">{listSummary(documents.data)}</p>
          )}
        </div>
        <Button ref={uploadButton} variant="primary" onClick={() => setUploading(true)}>
          Upload document
        </Button>
      </div>

      {uploading && <UploadDocumentForm onDone={closeUpload} />}

      {documents.isPending ? (
        <ListSkeleton />
      ) : !documents.data ? (
        <div role="alert" className="border border-gap/40 bg-gap-tint p-5">
          <p className="font-medium text-gap">Documents could not be loaded.</p>
          <p className="mt-1 text-sm text-ink">{errorMessage(documents.error)}</p>
          <Button className="mt-3" onClick={() => void documents.refetch()}>
            Try again
          </Button>
        </div>
      ) : documents.data.length === 0 ? (
        <div className="border border-dashed border-rule-strong bg-sheet px-6 py-12 text-center">
          <p className="font-medium">No documents yet</p>
          <p className="mt-1 text-sm text-graphite">
            Upload a PDF invoice, lease or market report to start reviewing.
          </p>
          <Button className="mt-4" variant="primary" onClick={() => setUploading(true)}>
            Upload document
          </Button>
        </div>
      ) : (
        <DocumentTable documents={documents.data} />
      )}
    </>
  );
}

function DocumentTable({ documents }: { documents: readonly DocumentSummaryDto[] }) {
  const now = useNow();
  return (
    <div className="border border-rule bg-sheet">
      <table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">Documents with extraction status and review progress</caption>
        <thead className="border-b border-rule text-[13px] text-graphite">
          <tr>
            <th scope="col" className="px-4 py-2.5 font-medium">
              Document
            </th>
            <th scope="col" className="px-4 py-2.5 font-medium">
              Status
            </th>
            <th scope="col" className="hidden px-4 py-2.5 font-medium sm:table-cell">
              Versions
            </th>
            <th scope="col" className="px-4 py-2.5 font-medium">
              Review
            </th>
            <th scope="col" className="hidden px-4 py-2.5 font-medium md:table-cell">
              Updated
            </th>
          </tr>
        </thead>
        <tbody>
          {documents.map((d) => (
            <DocumentRow key={d.id} doc={d} now={now} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Versions are numbered 1..n per document and never deleted, so the latest number is the count.
const versionCountLabel = (n: number) => `${n} ${n === 1 ? 'version' : 'versions'}`;

function DocumentRow({ doc, now }: { doc: DocumentSummaryDto; now: number }) {
  const retry = useRetryAny();
  const { progress } = doc;
  return (
    // The title link stretches over the whole row, so anywhere on it opens the document.
    <tr className="relative cursor-pointer border-b border-rule align-top last:border-b-0 hover:bg-desk/50">
      <td className="px-4 py-3.5">
        <Link
          href={`/documents/${encodeURIComponent(doc.id)}`}
          className="font-medium text-ink after:absolute after:inset-0 after:content-[''] hover:underline"
        >
          {doc.title}
        </Link>
        <div className="mt-0.5 text-[13px] text-graphite">
          {DOCUMENT_TYPE_LABELS[doc.type]}
          <span className="sm:hidden"> · {versionCountLabel(doc.currentVersion.number)}</span>
        </div>
      </td>
      <td className="px-4 py-3.5">
        <StatusBadge status={doc.status} />
        {doc.status === 'failed' && (
          <div className="mt-1.5 max-w-64">
            {doc.currentVersion.failureReason && (
              <p className="text-[13px] text-gap">{doc.currentVersion.failureReason}</p>
            )}
            <Button
              size="sm"
              className="relative z-10 mt-1.5"
              disabled={retry.isPending}
              onClick={() => retry.mutate(doc.id)}
              aria-label={`Retry extraction of ${doc.title}`}
            >
              {retry.isPending ? 'Retrying…' : 'Retry'}
            </Button>
            {retry.isError && (
              <p role="alert" className="mt-1 text-[13px] text-gap">
                {errorMessage(retry.error)}
              </p>
            )}
          </div>
        )}
      </td>
      <td className="hidden px-4 py-3.5 tabular-nums sm:table-cell">
        {versionCountLabel(doc.currentVersion.number)}
      </td>
      <td className="px-4 py-3.5">
        {progress.total === 0 ? (
          <span className="text-[13px] text-graphite">No values yet</span>
        ) : (
          <div className="w-36 sm:w-44">
            <ReviewProgress progress={progress} />
            <p className="mt-1.5 text-[13px]">
              <span
                className={progress.pending > 0 ? 'font-semibold text-pending' : 'text-graphite'}
              >
                {needsReviewLabel(progress.pending)}
              </span>
              {progress.carried_over > 0 && (
                <span className="text-carried"> · {progress.carried_over} carried over</span>
              )}
            </p>
          </div>
        )}
      </td>
      <td className="hidden px-4 py-3.5 text-[13px] whitespace-nowrap text-graphite md:table-cell">
        <time dateTime={doc.updatedAt} title={formatTimestamp(doc.updatedAt)}>
          {now === 0 ? formatTimestamp(doc.updatedAt) : formatRelativeTime(doc.updatedAt, now)}
        </time>
      </td>
    </tr>
  );
}

function ListSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading documents"
      className="space-y-px border border-rule bg-sheet"
    >
      {Array.from({ length: 3 }, (_, i) => (
        <div key={i} className="flex items-center gap-6 px-4 py-4">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-4 w-20" />
          <Skeleton className="ml-auto h-2 w-40" />
        </div>
      ))}
    </div>
  );
}
