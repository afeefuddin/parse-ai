'use client';

import { DOCUMENT_TYPES, type DocumentType } from '@parse/contracts';
import { useEffect, useId, useRef, useState } from 'react';
import { errorMessage } from '../lib/api';
import { DOCUMENT_TYPE_LABELS } from '../lib/format';
import { useCreateDocument } from '../lib/queries';
import { useAnnounce } from './Announcer';
import { Dialog } from './Dialog';
import { Button, inputClass, labelClass } from './ui';

export function UploadDocumentForm({ onDone }: { onDone: () => void }) {
  const id = useId();
  const create = useCreateDocument();
  const announce = useAnnounce();
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => fileRef.current?.focus(), []);
  const [type, setType] = useState<DocumentType>('invoice');
  const [title, setTitle] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setFileError('Choose a PDF to upload.');
      fileRef.current?.focus();
      return;
    }
    if (file.type && file.type !== 'application/pdf') {
      setFileError('Only PDF files can be uploaded.');
      fileRef.current?.focus();
      return;
    }
    setFileError(null);
    create.mutate(
      { file, type, title: title.trim() || undefined },
      {
        onSuccess: (doc) => {
          announce(`Uploaded ${doc.title}. It is queued for extraction.`);
          onDone();
        },
      },
    );
  }

  const serverError = create.isError ? errorMessage(create.error) : null;

  return (
    <Dialog
      title="Upload a document"
      description="The PDF is queued for extraction right away. Values appear for review when it finishes."
      busy={create.isPending}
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
            aria-invalid={fileError ? true : undefined}
            aria-describedby={fileError ? `${id}-file-error` : undefined}
            onChange={() => setFileError(null)}
            className={`${inputClass} mt-1 file:mr-3 file:rounded file:border-0 file:bg-desk file:px-2 file:py-0.5 file:text-sm file:text-ink`}
          />
          {fileError && (
            <p id={`${id}-file-error`} className="mt-1 text-[13px] text-gap">
              {fileError}
            </p>
          )}
        </div>
        <div>
          <label htmlFor={`${id}-type`} className={labelClass}>
            Type
          </label>
          <select
            id={`${id}-type`}
            value={type}
            onChange={(e) => setType(e.target.value as DocumentType)}
            className={`${inputClass} mt-1`}
          >
            {DOCUMENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {DOCUMENT_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-title`} className={labelClass}>
            Title <span className="font-normal text-graphite">(optional)</span>
          </label>
          <input
            id={`${id}-title`}
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Lease, 1200 Harbor Street"
            className={`${inputClass} mt-1`}
          />
        </div>
        {serverError && (
          <p role="alert" className="text-sm text-gap">
            Upload failed: {serverError}
          </p>
        )}
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="quiet" disabled={create.isPending} onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={create.isPending}>
            {create.isPending ? 'Uploading…' : 'Upload'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
