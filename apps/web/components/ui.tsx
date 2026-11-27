'use client';

import { forwardRef, useSyncExternalStore } from 'react';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'secondary' | 'quiet';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-ink text-sheet hover:bg-[#2b3744] disabled:bg-rule-strong',
  secondary: 'border border-rule-strong bg-sheet text-ink hover:border-ink disabled:text-graphite disabled:border-rule',
  quiet: 'text-graphite underline-offset-4 hover:text-ink hover:underline disabled:no-underline',
};

export const Button = forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' }
>(function Button({ variant = 'secondary', size = 'md', className, type = 'button', ...props }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-[3px] font-medium transition-colors duration-150 disabled:cursor-not-allowed',
        size === 'sm' ? 'min-h-8 px-2.5 text-[13px]' : 'min-h-9 px-3.5 text-sm',
        variant === 'quiet' && 'px-1',
        VARIANTS[variant],
        className,
      )}
      {...props}
    />
  );
});

/** Keyboard shortcuts must never fire while the reviewer is typing. */
export function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  );
}

export const inputClass =
  'block w-full rounded-[3px] border border-rule-strong bg-sheet px-2.5 py-1.5 text-sm text-ink placeholder:text-graphite/70 focus-visible:border-ink aria-[invalid=true]:border-gap';

export const labelClass = 'block text-[13px] font-medium text-ink';

// A shared minute clock: relative timestamps re-render together without each row owning a timer.
let now = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      listeners.forEach((l) => l());
    }, 30_000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** Current time, refreshed every 30 s; 0 during server render so nothing time-relative is hydrated. */
export function useNow(): number {
  return useSyncExternalStore(
    subscribe,
    () => now,
    () => 0,
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cx('animate-pulse rounded-[3px] bg-rule/60', className)} />;
}
