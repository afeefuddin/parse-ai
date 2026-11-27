'use client';

import type { ReviewRequest, ReviewResponseDto, ValueDto } from '@parse/contracts';
import { useRef, useState } from 'react';
import { ApiError, errorMessage } from '../lib/api';
import {
  FIELD_TYPE_LABELS,
  effectiveDisplay,
  extractedDisplay,
  humanizeField,
  previousDisplay,
} from '../lib/format';
import { useReview } from '../lib/queries';
import { ReviewHistory } from './ReviewHistory';
import { ValueStateBadge } from './StatusBadge';
import { CorrectForm } from './CorrectForm';
import { Button, cx, isEditable } from './ui';

const STATE_RULE: Record<ValueDto['state'], string> = {
  pending: 'border-l-pending',
  approved: 'border-l-approved',
  corrected: 'border-l-corrected',
  carried_over: 'border-l-carried border-dashed',
};

export interface ValueCardProps {
  value: ValueDto;
  documentId: string;
  reviewable: boolean;
  selected: boolean;
  onSelect: (id: string) => void;
  onReviewed: (value: ValueDto, response: ReviewResponseDto, request: ReviewRequest) => void;
}

export function ValueCard({
  value,
  documentId,
  reviewable,
  selected,
  onSelect,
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
  // Shortcuts and buttons share these, so `a` can't overwrite a review the reviewer hasn't chosen to change.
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

  function startCorrect() {
    review.reset();
    setCorrecting(true);
  }

  function cancelCorrect() {
    setCorrecting(false);
    review.reset();
    requestAnimationFrame(() => correctButton.current?.focus());
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || isEditable(event.target))
      return;
    if (event.key === 'a' && canApprove) {
      event.preventDefault();
      send({ action: 'approve' });
    } else if (event.key === 'c' && canCorrect) {
      event.preventDefault();
      startCorrect();
    }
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
      onClick={() => onSelect(value.id)}
      onKeyDown={onKeyDown}
      className={cx(
        'relative scroll-mt-2 border border-l-4 border-rule bg-sheet px-3 py-2.5 transition-shadow duration-150 sm:px-4',
        pending && missing ? 'hatch-gap border-l-gap' : STATE_RULE[value.state],
        selected && 'shadow-[0_0_0_1px_var(--color-ink)]',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex items-baseline gap-2">
          <h4 id={labelId} className="text-sm leading-tight font-semibold">
            {label}
          </h4>
          <span className="text-xs text-graphite">{FIELD_TYPE_LABELS[value.fieldType]}</span>
        </div>
        <ValueStateBadge state={value.state} gap={missing} />
      </div>

      <ValueBody value={value} missing={missing} corrected={corrected} />
      <ChangeNotes value={value} />

      {value.evidence && (
        <blockquote className="mt-2 border-l-2 border-highlight pl-3 text-[13px] leading-relaxed text-graphite">
          {corrected ? (
            <span className="mr-1.5 font-sans text-xs font-medium">Extraction quote:</span>
          ) : (
            <span className="sr-only">Source quote: </span>
          )}
          <span className="font-mono text-ink/85">“{value.evidence.quote}”</span>
        </blockquote>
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
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {showActions || (pending && !reviewable) ? (
            <>
              {value.state !== 'approved' && (
                <Button
                  variant={pending ? 'primary' : 'secondary'}
                  size="sm"
                  disabled={!canApprove}
                  onClick={() => send({ action: 'approve' })}
                  aria-keyshortcuts="a"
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
                aria-keyshortcuts="c"
                aria-describedby={labelId}
              >
                {value.isGap && !corrected ? 'Enter value' : 'Correct'}
              </Button>
              {changing && (
                <Button variant="quiet" size="sm" onClick={() => setChanging(false)}>
                  Keep current review
                </Button>
              )}
            </>
          ) : (
            reviewable && (
              <Button
                variant="quiet"
                size="sm"
                onClick={() => setChanging(true)}
                aria-describedby={labelId}
              >
                Change review
              </Button>
            )
          )}
        </div>
      )}

      <ReviewHistory reviews={value.reviews} fieldType={value.fieldType} />
    </article>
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
          <span className="text-lg font-semibold tracking-tight text-corrected">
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
  return <p className="mt-1 text-lg font-semibold tracking-tight break-words">{effective}</p>;
}

function ChangeNotes({ value }: { value: ValueDto }) {
  const { previous, latestReview } = value;
  if (value.changeKind === 'changed' && previous) {
    const prev = previousDisplay(previous, value.fieldType);
    const prevReview = previous.latestReview ? previous.latestReview.action : 'not reviewed';
    return (
      <p className="mt-1.5 text-sm">
        <span className="font-semibold text-pending">
          Changed since version {previous.versionNumber}
        </span>
        <span className="text-graphite">
          {' '}
          — version {previous.versionNumber} had{' '}
          <span className="text-ink">{prev ?? 'not found'}</span> · {prevReview}
        </span>
      </p>
    );
  }
  if (value.state === 'carried_over' && latestReview) {
    return (
      <p className="mt-1.5 text-sm text-carried">
        Carried over from version{' '}
        {latestReview.carriedFromVersion ?? previous?.versionNumber ?? '?'} ({latestReview.action})
        <span className="text-graphite"> — the quote and value are unchanged</span>
      </p>
    );
  }
  return null;
}
