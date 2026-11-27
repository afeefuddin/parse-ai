'use client';

import type {
  ReviewRequest,
  ReviewResponseDto,
  ValueDto,
  VersionDetailDto,
} from '@parse/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { groupValues, humanizeField } from '../lib/format';
import { useAnnounce } from './Announcer';
import { DocumentText } from './DocumentText';
import { isEditable } from './ui';
import { ValueCard } from './ValueCard';

function focusValue(id: string) {
  document.getElementById(`value-${id}`)?.focus();
}

/** Values on the left (attention first), the version's text on the right with the active quote highlighted. */
export function ReviewWorkbench({
  documentId,
  version,
}: {
  documentId: string;
  version: VersionDetailDto;
}) {
  const announce = useAnnounce();
  const sections = useMemo(() => groupValues(version.values), [version.values]);
  const ordered = useMemo(() => sections.flatMap((s) => s.values), [sections]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ id: string } | null>(null);
  const [reveal, setReveal] = useState({ n: 0, scrollPage: false });
  const showSource = useCallback((id: string, scrollPage = false) => {
    setSelectedId(id);
    setReveal((r) => ({ n: r.n + 1, scrollPage }));
  }, []);

  const selected = ordered.some((v) => v.id === selectedId) ? selectedId : (ordered[0]?.id ?? null);
  const activeId = selected;
  // The save callback outlives the render that sent it, so it reads the live selection from here.
  const selectedRef = useRef(selected);
  const orderedRef = useRef(ordered);
  useEffect(() => {
    selectedRef.current = selected;
    orderedRef.current = ordered;
  }, [selected, ordered]);
  // Saved this session; covers back-to-back saves that land before the refetch shows them as reviewed.
  const savedIds = useRef(new Set<string>());

  useEffect(() => {
    if (focusRequest) focusValue(focusRequest.id);
  }, [focusRequest]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || isEditable(event.target)) return;
      // Outside the values column, leave controls and the document text pane to their own keys.
      const target = event.target instanceof Element ? event.target : null;
      if (
        target &&
        !target.closest('[data-values]') &&
        target.closest('a, button, summary, select, nav, pre')
      )
        return;
      if (event.key !== 'j' && event.key !== 'k') return;
      if (ordered.length === 0) return;
      event.preventDefault();
      const index = ordered.findIndex((v) => v.id === selected);
      const nextIndex =
        index === -1
          ? 0
          : Math.min(ordered.length - 1, Math.max(0, index + (event.key === 'j' ? 1 : -1)));
      const next = ordered[nextIndex];
      if (next) {
        setSelectedId(next.id);
        setFocusRequest({ id: next.id });
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ordered, selected]);

  const onReviewed = useCallback(
    (value: ValueDto, response: ReviewResponseDto, request: ReviewRequest) => {
      const verb =
        request.action === 'approve'
          ? value.isGap
            ? 'Confirmed missing'
            : 'Approved'
          : 'Corrected';
      const remaining = response.progress.pending;
      announce(
        `${verb} ${humanizeField(value.field)}. ${remaining === 0 ? 'Nothing left to review.' : `${remaining} left to review.`}`,
      );
      savedIds.current.add(value.id);
      // The reviewer moved on while this save was in flight (another card, a link, the text pane): stay put.
      const card = document.getElementById(`value-${value.id}`);
      const focus = document.activeElement;
      const focusMoved = focus && focus !== document.body && !card?.contains(focus);
      if (selectedRef.current !== value.id || focusMoved) return;
      // Next pending value after this one in the order the reviewer saw, wrapping once; pending-ness comes
      // from the latest data so a second quick save doesn't land on a card the first one just reviewed.
      const pending = new Set(
        orderedRef.current
          .filter((v) => v.state === 'pending' && !savedIds.current.has(v.id))
          .map((v) => v.id),
      );
      const index = ordered.findIndex((v) => v.id === value.id);
      const after = [...ordered.slice(index + 1), ...ordered.slice(0, Math.max(index, 0))];
      const target = after.find((v) => pending.has(v.id))?.id ?? value.id;
      setSelectedId(target);
      setFocusRequest({ id: target });
    },
    [announce, ordered],
  );

  return (
    // min-h keeps the workbench usable if the header grows (many versions, open upload form); the page
    // then scrolls instead of squeezing the values list to nothing.
    <div className="grid gap-6 lg:min-h-[26rem] lg:flex-1 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div
        data-values
        className="lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:px-1 lg:pt-1 lg:pr-3 lg:pb-6"
      >
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="sr-only">Extracted values</h2>
          <p className="hidden text-[13px] text-graphite lg:block">
            <kbd className="font-sans font-semibold text-ink">j</kbd>/
            <kbd className="font-sans font-semibold text-ink">k</kbd> move between values
            {version.reviewable && (
              <>
                , <kbd className="font-sans font-semibold text-ink">a</kbd> approve,{' '}
                <kbd className="font-sans font-semibold text-ink">c</kbd> correct
              </>
            )}
          </p>
        </div>
        <div className="space-y-5">
          {sections.map((section) => (
            <section key={section.key} aria-labelledby={`section-${section.key}`}>
              <h3
                id={`section-${section.key}`}
                className="mb-3 flex items-baseline gap-2 border-b border-rule pb-1.5 text-sm font-semibold"
              >
                {section.title}
                <span className="font-normal text-graphite tabular-nums">
                  {section.values.length}
                </span>
              </h3>
              <div className="space-y-2.5">
                {section.values.map((value) => (
                  <ValueCard
                    key={value.id}
                    value={value}
                    documentId={documentId}
                    reviewable={version.reviewable}
                    selected={value.id === selected}
                    onSelect={setSelectedId}
                    onShowSource={showSource}
                    onReviewed={onReviewed}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
      <div className="max-lg:h-[60vh] lg:flex lg:min-h-0 lg:flex-col lg:pb-6 [&>section]:h-full">
        <DocumentText
          text={version.parsedText}
          values={version.values}
          activeId={activeId}
          reveal={reveal}
          versionNumber={version.number}
        />
      </div>
    </div>
  );
}
