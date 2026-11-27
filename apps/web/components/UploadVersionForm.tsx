'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { errorMessage } from '../lib/api';
import { useUploadVersion } from '../lib/queries';
import { useAnnounce } from './Announcer';
import { Dialog } from './Dialog';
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
    <Dialog
      title="Upload a new version"
      description="Values whose quote and value are unchanged keep their review. Everything else comes back for review."
      busy={upload.isPending}
      onClose={onDone}
    >
      <form onSubmit={submit} noValidate className="space-y-4">
        <div>
          <label htmlFor={`${id}-file`} className={labelClass}>
            PDF file
          </label>
          <input
            ref={fileRef}
            id={`${id}-file`}
            type="file"
            accept="application/pdf,.pdf"
            required
            onChange={() => setFileError(null)}
            aria-invalid={message ? true : undefined}
            aria-describedby={message ? `${id}-error` : undefined}
            className={`${inputClass} mt-1 file:mr-3 file:rounded file:border-0 file:bg-desk file:px-2 file:py-0.5 file:text-sm file:text-ink`}
          />
          {message && (
            <p id={`${id}-error`} role="alert" className="mt-1 text-[13px] font-medium text-gap">
              {message}
            </p>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="quiet" disabled={upload.isPending} onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={upload.isPending}>
            {upload.isPending ? 'Uploading…' : 'Upload version'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
