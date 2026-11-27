'use client';

import type { FieldType } from '@parse/contracts';
import { useEffect, useId, useRef, useState } from 'react';
import { Button, inputClass, labelClass } from './ui';

const HINTS: Record<FieldType, string> = {
  string: 'Type the value exactly as it should read.',
  date: 'Any clear date, e.g. 2025-09-14 or Sep 14, 2025.',
  money: 'Amount with currency, e.g. $5,230.29 or 5230.29 USD.',
  number: 'A number, e.g. 12.',
  percent: 'A percentage, e.g. 4.2%.',
};

export function CorrectForm({
  fieldLabel,
  fieldType,
  initialValue,
  isGap,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  fieldLabel: string;
  fieldType: FieldType;
  initialValue: string;
  isGap: boolean;
  pending: boolean;
  error: string | null;
  onSubmit: (value: string, note: string | undefined) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initialValue);
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    if (error) inputRef.current?.focus();
  }, [error]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!value.trim()) {
      setMissing(true);
      inputRef.current?.focus();
      return;
    }
    onSubmit(value.trim(), note.trim() || undefined);
  }

  const message = missing ? 'Enter a value to save the correction.' : error;

  return (
    <form
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          // The save can't be withdrawn once sent; closing now would hide its result.
          if (!pending) onCancel();
        }
      }}
      aria-label={`${isGap ? 'Enter value for' : 'Correct'} ${fieldLabel}`}
      className="mt-3 border-t border-rule pt-3"
      noValidate
    >
      <label htmlFor={`${id}-value`} className={labelClass}>
        {isGap ? 'Value from the document' : 'Corrected value'}
      </label>
      <input
        ref={inputRef}
        id={`${id}-value`}
        value={value}
        maxLength={2000}
        required
        readOnly={pending}
        autoComplete="off"
        onChange={(e) => {
          setValue(e.target.value);
          setMissing(false);
        }}
        aria-invalid={message ? true : undefined}
        aria-describedby={`${id}-hint${message ? ` ${id}-error` : ''}`}
        className={`${inputClass} mt-1 font-medium`}
      />
      <p id={`${id}-hint`} className="mt-1 text-[13px] text-graphite">
        {HINTS[fieldType]}
      </p>
      {message && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-[13px] font-medium text-gap">
          {message}
        </p>
      )}
      <label htmlFor={`${id}-note`} className={`${labelClass} mt-3`}>
        Note <span className="font-normal text-graphite">(optional)</span>
      </label>
      <textarea
        id={`${id}-note`}
        value={note}
        maxLength={2000}
        rows={2}
        readOnly={pending}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Why the extracted value was wrong"
        className={`${inputClass} mt-1 resize-y`}
      />
      <div className="mt-3 flex items-center gap-2">
        <Button type="submit" variant="primary" size="sm" disabled={pending}>
          {pending ? 'Saving…' : 'Save correction'}
        </Button>
        <Button variant="quiet" size="sm" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
