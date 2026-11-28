'use client';

import type { ReviewRequest, ReviewResponseDto, ValueDto } from '@parse/contracts';
import { useRef, useState } from 'react';
import { ApiError, errorMessage } from '../lib/api';
import {
  FIELD_TYPE_LABELS,
  changeDelta,
  effectiveDisplay,
  extractedDisplay,
  humanizeField,
  previousDisplay,
} from '../lib/format';
import { useReview } from '../lib/queries';
import { ReviewHistory } from './ReviewHistory';
import { VALUE_STATE_GLYPHS, ValueStateBadge } from './StatusBadge';
import { CorrectForm } from './CorrectForm';
import { Button, cx } from './ui';

export interface ValueCardProps {
  value: ValueDto;
  documentId: string;
  reviewable: boolean;
  selected: boolean;
  onSelect: (id: string) => void;
  /** `scrollPage`: also bring the document pane on screen (narrow layouts, where it sits below the list). */
  onShowSource: (id: string, scrollPage?: boolean) => void;
  onReviewed: (value: ValueDto, response: ReviewResponseDto, request: ReviewRequest) => void;
}

export function ValueCard({
  value,
  documentId,
  reviewable,
  selected,
  onSelect,
  onShowSource,
  onReviewed,
}: ValueCardProps) {
  const review = useReview(documentId);
  const [correcting, setCorrecting] = useState(false);
  const [changing, setChanging] = useState(false);
  const correctButton = useRef<HTMLButtonElement>(null);

  const label = humanizeField(value.field);
  const pending = value.state === 'pending';
  const corrected = value.latestReview?.action === 'corrected';
  const missing = value.isGap && !corrected;
  const showActions = reviewable && (pending || changing);
  const canApprove = showActions && value.state !== 'approved' && !review.isPending && !correcting;
  const canCorrect = showActions && !review.isPending && !correcting;
  const approveLabel = value.isGap
    ? 'Confirm missing'
    : corrected
      ? 'Use extracted value'
      : 'Approve';
  const labelId = `value-${value.id}-label`;

  function send(body: ReviewRequest) {
    review.mutate(
      { valueId: value.id, body },
      {
        onSuccess: (response) => {
          setCorrecting(false);
          setChanging(false);
          onReviewed(value, response, body);
        },
      },
    );
  }

  function startChange() {
    setChanging(true);
    // The Edit button disappears; carry focus to the review actions it revealed.
    requestAnimationFrame(() => correctButton.current?.focus());
  }

  function startCorrect() {
    review.reset();
    setCorrecting(true);
  }

  function cancelCorrect() {
    setCorrecting(false);
    review.reset();
    requestAnimationFrame(() => correctButton.current?.focus());
  }

  const correctError =
    review.isError && review.variables?.body.action === 'correct'
      ? errorMessage(review.error)
      : null;
  const approveError =
    review.isError && review.variables?.body.action === 'approve' ? review.error : null;

  return (
    <article
      id={`value-${value.id}`}
      tabIndex={-1}
      aria-labelledby={labelId}
      aria-current={selected ? 'true' : undefined}
      onFocus={() => onSelect(value.id)}
      // Anywhere on the card shows its quote; controls inside it keep their own click.
      onClick={(event) => {
        const target = event.target as Element;
        if (target.closest('button, a, input, textarea, select, summary, label')) return;
        if (window.getSelection()?.toString()) return; // selecting text to copy, not a click
        onShowSource(value.id);
      }}
      className={cx(
        'relative cursor-pointer scroll-mt-2 overflow-hidden rounded-lg border bg-sheet px-4 py-3 transition-[border-color,box-shadow] duration-150',
        pending && missing && 'hatch-gap',
        // Selection wears the same yellow as the quote highlighted in the document text.
        selected
          ? 'border-ink/60 shadow-[0_1px_2px_rgb(23_32_42/0.06),0_6px_16px_-8px_rgb(23_32_42/0.25)] before:absolute before:inset-y-0 before:left-0 before:w-1 before:bg-highlight'
          : 'border-rule hover:border-rule-strong',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex items-baseline gap-2">
          <h4 id={labelId} className="text-[13px] leading-tight font-semibold text-ink">
            {label}
          </h4>
          <span className="text-xs text-graphite">
            <span aria-hidden="true">· </span>
            {FIELD_TYPE_LABELS[value.fieldType]}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <ValueStateBadge state={value.state} gap={missing} />
          {reviewable && !pending && !changing && !correcting && (
            <button
              type="button"
              onClick={startChange}
              aria-describedby={labelId}
              aria-label={`Edit review of ${label}`}
              className="inline-flex items-center gap-1 rounded-md border border-rule px-1.5 py-0.5 text-xs font-medium text-graphite transition-colors duration-150 hover:border-rule-strong hover:bg-desk hover:text-ink"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                className="size-3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              >
                <path d="M10.5 2.5l3 3L6 13H3v-3z" strokeLinejoin="round" />
                <path d="M9 4l3 3" />
              </svg>
              Edit
            </button>
          )}
        </div>
      </div>

      <ValueBody value={value} missing={missing} corrected={corrected} />
      <ChangeNotes value={value} />

      {value.evidence && (
        <SourceLine
          quote={value.evidence.quote}
          label={corrected ? 'Extraction source' : 'Source'}
          selected={selected}
          onClick={() => onShowSource(value.id, true)}
        />
      )}

      {approveError && (
        <p role="alert" className="mt-2 text-[13px] font-medium text-gap">
          {approveError instanceof ApiError && approveError.code === 'version_not_reviewable'
            ? 'This version can no longer be reviewed: a newer version exists.'
            : errorMessage(approveError)}
        </p>
      )}

      {correcting ? (
        <CorrectForm
          fieldLabel={label}
          fieldType={value.fieldType}
          initialValue={value.effectiveValue?.raw ?? ''}
          isGap={value.isGap}
          pending={review.isPending}
          error={correctError}
          onSubmit={(v, note) => send({ action: 'correct', value: v, note })}
          onCancel={cancelCorrect}
        />
      ) : (
        (showActions || (pending && !reviewable)) && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {value.state !== 'approved' && (
              <Button
                variant={pending ? 'primary' : 'secondary'}
                size="sm"
                disabled={!canApprove}
                onClick={() => send({ action: 'approve' })}
                aria-describedby={labelId}
              >
                {review.isPending ? 'Saving…' : approveLabel}
              </Button>
            )}
            <Button
              ref={correctButton}
              size="sm"
              disabled={!canCorrect}
              onClick={startCorrect}
              aria-describedby={labelId}
            >
              {value.isGap && !corrected ? 'Enter value' : 'Correct'}
            </Button>
            {changing && (
              <Button variant="quiet" size="sm" onClick={() => setChanging(false)}>
                Keep current review
              </Button>
            )}
          </div>
        )
      )}

      <ReviewHistory reviews={value.reviews} fieldType={value.fieldType} />
    </article>
  );
}

/** The quote, marked like the highlighter in the document text; clicking scrolls the text to that passage. */
function SourceLine({
  quote,
  label,
  selected,
  onClick,
}: {
  quote: string;
  label: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={quote}
      aria-label={`${label}: “${quote}”. Show in document text`}
      className="group mt-3 flex w-full max-w-full cursor-pointer items-center gap-2 text-left text-[13px]"
    >
      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-graphite group-hover:text-ink">
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className="size-3.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="M4 1.75h5.5L13 5.25v9H4z" strokeLinejoin="round" />
          <path d="M6.5 8.5h4M6.5 11h4" strokeLinecap="round" />
        </svg>
        {label}
      </span>
      <span className="min-w-0 truncate">
        <mark
          className={cx(
            'rounded-[3px] px-1 py-0.5 text-ink transition-colors duration-150 box-decoration-clone',
            selected ? 'bg-highlight' : 'bg-highlight-faint group-hover:bg-highlight',
          )}
        >
          {quote}
        </mark>
      </span>
    </button>
  );
}

function ValueBody({
  value,
  missing,
  corrected,
}: {
  value: ValueDto;
  missing: boolean;
  corrected: boolean;
}) {
  if (missing) {
    const confirmed = value.state !== 'pending';
    return (
      <div className="mt-1">
        <p
          className={cx(
            'text-lg font-semibold tracking-tight',
            confirmed ? 'text-graphite' : 'text-gap',
          )}
        >
          {confirmed ? 'Confirmed not in the document' : 'Not found in the document'}
        </p>
        {value.gapReason && <p className="mt-1 text-sm text-ink">{value.gapReason}</p>}
      </div>
    );
  }
  const effective = effectiveDisplay(value);
  if (corrected) {
    const extracted = extractedDisplay(value);
    return (
      <div className="mt-1">
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-xl font-semibold tracking-tight text-corrected">
            <span className="sr-only">Reviewed value: </span>
            {effective}
          </span>
          <del className="text-base text-graphite decoration-gap/70">
            <span className="sr-only">Extracted value: </span>
            {extracted ?? 'not found'}
          </del>
        </p>
        {value.latestReview?.note && (
          <p className="mt-1 text-sm text-ink/80 italic">“{value.latestReview.note}”</p>
        )}
      </div>
    );
  }
  return <p className="mt-1 text-xl font-semibold tracking-tight break-words">{effective}</p>;
}

const REVIEW_TEXT_STYLES = { approved: 'text-approved', corrected: 'text-corrected' } as const;

/** What this field looked like in the version this one was compared against. */
function ChangeNotes({ value }: { value: ValueDto }) {
  const { previous, latestReview } = value;
  if (value.changeKind === 'changed' && previous) {
    const prev = previousDisplay(previous, value.fieldType);
    const prevAction = previous.latestReview?.action;
    const delta = changeDelta(value);
    return (
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-rule bg-desk/60 px-2.5 py-1.5 text-[13px]">
        <span className="sr-only">Changed since version {previous.versionNumber}.</span>
        <span
          aria-hidden="true"
          title={`Version ${previous.versionNumber}`}
          className="rounded-[3px] border border-rule-strong/40 bg-sheet px-1 font-mono text-[11px] leading-4 font-semibold text-graphite"
        >
          v{previous.versionNumber}
        </span>
        <span className="text-graphite">was</span>
        <span className="font-medium break-words text-ink">{prev ?? 'not found'}</span>
        {prevAction ? (
          <span className={cx('text-xs font-medium', REVIEW_TEXT_STYLES[prevAction])}>
            <span aria-hidden="true">{VALUE_STATE_GLYPHS[prevAction]} </span>
            {prevAction}
          </span>
        ) : (
          <span className="text-xs text-graphite">not reviewed</span>
        )}
        {delta && (
          <span className="ml-auto font-semibold whitespace-nowrap text-pending">
            <span className="sr-only">Difference: </span>
            {delta}
          </span>
        )}
      </div>
    );
  }
  if (value.state === 'carried_over' && latestReview) {
    const from = latestReview.carriedFromVersion ?? previous?.versionNumber;
    return (
      <p className="mt-1.5 text-[13px] text-carried">
        Unchanged since {from ? `v${from}` : 'the previous version'}
        <span className="text-graphite"> · review carried over</span>
      </p>
    );
  }
  return null;
}
