'use client';

import { useEffect, useId, useRef } from 'react';

/**
 * A modal on the native <dialog>: the browser traps focus, makes the page inert and handles Escape.
 * While `busy` (an upload in flight) it can't be dismissed, so the result is never hidden mid-request.
 */
export function Dialog({
  title,
  description,
  busy = false,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  busy?: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  function dismiss() {
    if (!busy) onClose();
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-description` : undefined}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      // A click whose target is the <dialog> itself landed on the backdrop, outside the panel.
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
      className="dialog-panel m-auto w-[min(30rem,calc(100vw-2rem))] rounded-xl border border-rule bg-sheet p-0 text-ink shadow-[0_24px_60px_-20px_rgb(23_32_42/0.45)] backdrop:bg-ink/35"
    >
      <div className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <h2 id={`${id}-title`} className="text-lg leading-tight font-semibold tracking-tight">
            {title}
          </h2>
          <button
            type="button"
            onClick={dismiss}
            disabled={busy}
            aria-label="Close"
            className="-mt-1 -mr-2 rounded-md p-1.5 text-graphite transition-colors hover:bg-desk hover:text-ink disabled:opacity-40"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {description && (
          <p id={`${id}-description`} className="mt-1.5 text-sm text-graphite">
            {description}
          </p>
        )}
        <div className="mt-5">{children}</div>
      </div>
    </dialog>
  );
}
