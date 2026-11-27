'use client';

import type { ValueDto } from '@parse/contracts';
import { useEffect, useMemo, useRef } from 'react';
import { humanizeField, splitHighlights } from '../lib/format';

/**
 * The version's own parsed text, with every evidence quote faintly underlined and the active one
 * highlighted and scrolled into view inside the pane (never the page).
 */
export function DocumentText({
  text,
  values,
  activeId,
  reveal = { n: 0, scrollPage: false },
  versionNumber,
}: {
  text: string | null;
  values: readonly ValueDto[];
  activeId: string | null;
  /** Bumped when the reviewer clicks a value's source pill: always scroll to it and replay the highlight. */
  reveal?: { n: number; scrollPage: boolean };
  versionNumber: number;
}) {
  const pane = useRef<HTMLPreElement>(null);
  const segments = useMemo(
    () =>
      text
        ? splitHighlights(
            text,
            values.flatMap((v) =>
              v.evidence ? [{ id: v.id, start: v.evidence.start, end: v.evidence.end }] : [],
            ),
          )
        : [],
    [text, values],
  );
  const activeValue = values.find((v) => v.id === activeId);

  useEffect(() => {
    const container = pane.current;
    const mark = container?.querySelector<HTMLElement>('[data-active="true"]');
    if (!container || !mark) return;
    const paneBox = container.getBoundingClientRect();
    const markBox = mark.getBoundingClientRect();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Asked for explicitly: on narrow screens the pane sits below the list, so bring it into view first.
    if (reveal.scrollPage)
      container.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
    if (markBox.top >= paneBox.top + 24 && markBox.bottom <= paneBox.bottom - 24) return;
    container.scrollTo({
      top: container.scrollTop + (markBox.top - paneBox.top) - paneBox.height / 3,
      behavior: reduced ? 'auto' : 'smooth',
    });
  }, [activeId, segments, reveal]);

  return (
    <section
      aria-labelledby="document-text-heading"
      className="flex min-h-0 flex-col border border-rule bg-sheet"
    >
      <div className="flex items-baseline justify-between gap-3 border-b border-rule px-4 py-2.5">
        <h2 id="document-text-heading" className="text-sm font-semibold">
          Document text <span className="font-normal text-graphite">· Version {versionNumber}</span>
        </h2>
        <p className="truncate text-[13px] text-graphite">
          {activeValue
            ? activeValue.evidence
              ? `Showing quote for ${humanizeField(activeValue.field)}`
              : `${humanizeField(activeValue.field)} has no quote in the text`
            : null}
        </p>
      </div>
      {text === null ? (
        <p className="px-4 py-8 text-sm text-graphite">
          The text appears here once the PDF has been read.
        </p>
      ) : (
        <pre
          ref={pane}
          tabIndex={0}
          aria-label={`Parsed text of version ${versionNumber}`}
          className="min-h-0 flex-1 overflow-auto px-4 py-4 font-mono text-[13px] leading-[1.7] break-words whitespace-pre-wrap text-ink/90 sm:px-6"
        >
          {segments.map((s) => {
            if (s.ids.length === 0) return s.text;
            const active = activeId !== null && s.ids.includes(activeId);
            return (
              <mark
                key={`${s.start}-${active ? `on-${reveal.n}` : 'off'}`}
                data-active={active}
                className={
                  active ? 'evidence-active' : 'evidence-passive bg-transparent text-current'
                }
              >
                {s.text}
              </mark>
            );
          })}
        </pre>
      )}
    </section>
  );
}
