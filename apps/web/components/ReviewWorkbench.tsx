'use client';

import type { ReviewRequest, ReviewResponseDto, ValueDto, VersionDetailDto } from '@parse/contracts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { groupValues, humanizeField } from '../lib/format';
import { useAnnounce } from './Announcer';
import { DocumentText } from './DocumentText';
import { isEditable } from './ui';
import { ValueCard } from './ValueCard';

function focusValue(id: string) {
  document.getElementById(`value-${id}`)?.focus();
}

/** Values on the left (attention first), the version's text on the right with the active quote highlighted. */
export function ReviewWorkbench({ documentId, version }: { documentId: string; version: VersionDetailDto }) {
  const announce = useAnnounce();
  const sections = useMemo(() => groupValues(version.values), [version.values]);
  const ordered = useMemo(() => sections.flatMap((s) => s.values), [sections]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ id: string } | null>(null);

  const selected = ordered.some((v) => v.id === selectedId) ? selectedId : (ordered[0]?.id ?? null);
  const activeId = hoveredId ?? selected;

  useEffect(() => {
    if (focusRequest) focusValue(focusRequest.id);
  }, [focusRequest]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || isEditable(event.target)) return;
      if (event.key !== 'j' && event.key !== 'k') return;
      if (ordered.length === 0) return;
      event.preventDefault();
      const index = ordered.findIndex((v) => v.id === selected);
      const nextIndex =
        index === -1 ? 0 : Math.min(ordered.length - 1, Math.max(0, index + (event.key === 'j' ? 1 : -1)));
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
      const verb = request.action === 'approve' ? (value.isGap ? 'Confirmed missing' : 'Approved') : 'Corrected';
      const remaining = response.progress.pending;
      announce(
        `${verb} ${humanizeField(value.field)}. ${remaining === 0 ? 'Nothing left to review.' : `${remaining} left to review.`}`,
      );
      // The card moves to another section once reviewed; carry the reviewer on to the next pending value.
      const nextPending = ordered.find((v) => v.state === 'pending' && v.id !== value.id);
      const target = nextPending?.id ?? value.id;
      setSelectedId(target);
      setFocusRequest({ id: target });
    },
    [announce, ordered],
  );

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:items-start">
      <div>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="sr-only">Extracted values</h2>
          <p className="hidden text-[13px] text-graphite lg:block">
            <kbd className="font-sans font-semibold text-ink">j</kbd>/<kbd className="font-sans font-semibold text-ink">k</kbd>{' '}
            move between values
            {version.reviewable && (
              <>
                , <kbd className="font-sans font-semibold text-ink">a</kbd> approve,{' '}
                <kbd className="font-sans font-semibold text-ink">c</kbd> correct
              </>
            )}
          </p>
        </div>
        <div className="space-y-8">
          {sections.map((section) => (
            <section key={section.key} aria-labelledby={`section-${section.key}`}>
              <h3
                id={`section-${section.key}`}
                className="mb-3 flex items-baseline gap-2 border-b border-rule pb-1.5 text-sm font-semibold"
              >
                {section.title}
                <span className="font-normal text-graphite tabular-nums">{section.values.length}</span>
              </h3>
              <div className="space-y-3">
                {section.values.map((value) => (
                  <ValueCard
                    key={value.id}
                    value={value}
                    documentId={documentId}
                    reviewable={version.reviewable}
                    selected={value.id === selected}
                    onSelect={setSelectedId}
                    onHover={setHoveredId}
                    onReviewed={onReviewed}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
      <div className="max-lg:h-[60vh] lg:sticky lg:top-4 lg:flex lg:h-[calc(100dvh-2rem)] lg:flex-col [&>section]:h-full">
        <DocumentText
          text={version.parsedText}
          values={version.values}
          activeId={activeId}
          versionNumber={version.number}
        />
      </div>
    </div>
  );
}
