'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

const AnnouncerContext = createContext<(message: string) => void>(() => {});

/** One polite live region for the app, so status changes and review results reach screen readers. */
export function AnnouncerProvider({ children }: { children: React.ReactNode }) {
  const [message, setMessage] = useState('');
  const timeout = useRef<ReturnType<typeof setTimeout>>(undefined);

  const announce = useCallback((next: string) => {
    // Clear first so repeating the same sentence is still announced.
    setMessage('');
    clearTimeout(timeout.current);
    timeout.current = setTimeout(() => setMessage(next), 50);
  }, []);

  useEffect(() => () => clearTimeout(timeout.current), []);

  return (
    <AnnouncerContext.Provider value={announce}>
      {children}
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {message}
      </div>
    </AnnouncerContext.Provider>
  );
}

export function useAnnounce() {
  return useContext(AnnouncerContext);
}

/** Announces when an item's status changes between polls (not on first load). */
export function useAnnounceTransitions(items: readonly { key: string; status: string; message: string }[]) {
  const announce = useAnnounce();
  const previous = useRef<Map<string, string> | null>(null);

  useEffect(() => {
    const next = new Map(items.map((i) => [i.key, i.status]));
    if (previous.current) {
      const changed = items.filter((i) => {
        const before = previous.current?.get(i.key);
        return before !== undefined && before !== i.status;
      });
      if (changed.length > 0) announce(changed.map((i) => i.message).join(' '));
    }
    previous.current = next;
  }, [items, announce]);
}
