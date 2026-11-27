'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { errorMessage } from '../lib/api';
import { useUploadVersion } from '../lib/queries';
import { useAnnounce } from './Announcer';
import { Button, inputClass, labelClass } from './ui';

export function UploadVersionForm({
  documentId,
  onDone,
}: {
  documentId: string;
  onDone: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const announce = useAnnounce();
  const upload = useUploadVersion(documentId);
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  useEffect(() => fileRef.current?.focus(), []);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setFileError('Choose a PDF to upload.');
      fileRef.current?.focus();
      return;
    }
    setFileError(null);
    upload.mutate(file, {
      onSuccess: (doc) => {
        announce(`Uploaded version ${doc.currentVersion.number}. It is queued for extraction.`);
        onDone();
        router.push(`/documents/${encodeURIComponent(documentId)}`);
      },
    });
  }

  const message = fileError ?? (upload.isError ? errorMessage(upload.error) : null);

  return (
    <form
      onSubmit={submit}
      aria-label="Upload new version"
      className="mt-3 border border-rule bg-sheet p-4"
      noValidate
    >
      <label htmlFor={`${id}-file`} className={labelClass}>
        New version (PDF)
      </label>
      <p className="mt-0.5 text-[13px] text-graphite">
        Values whose quote and value are unchanged keep their review; everything else comes back for
        review.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input
          ref={fileRef}
          id={`${id}-file`}
          type="file"
          accept="application/pdf,.pdf"
          required
          onChange={() => setFileError(null)}
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? `${id}-error` : undefined}
          className={`${inputClass} max-w-sm file:mr-3 file:border-0 file:bg-desk file:px-2 file:py-0.5 file:text-sm`}
        />
        <Button type="submit" variant="primary" size="sm" disabled={upload.isPending}>
          {upload.isPending ? 'Uploading…' : 'Upload version'}
        </Button>
        <Button variant="quiet" size="sm" disabled={upload.isPending} onClick={onDone}>
          Cancel
        </Button>
      </div>
      {message && (
        <p id={`${id}-error`} role="alert" className="mt-2 text-[13px] font-medium text-gap">
          {message}
        </p>
      )}
    </form>
  );
}
