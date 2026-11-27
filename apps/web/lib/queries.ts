'use client';

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  DocumentDetailDto,
  DocumentSummaryDto,
  DocumentType,
  ReviewRequest,
  ReviewResponseDto,
  VersionDetailDto,
} from '@parse/contracts';
import { api, type UploadResponse } from './api';
import { isInFlight } from './format';

/**
 * Poll only while something visible is still moving. One reviewer, a handful of transitions per
 * document over seconds: polling is stateless and survives API restarts, which a stream would not.
 */
const POLL_MS = 2000;

export const queryKeys = {
  documents: ['documents'] as const,
  document: (id: string) => ['documents', id] as const,
  version: (id: string, number: number) => ['documents', id, 'versions', number] as const,
};

export function useDocuments() {
  return useQuery({
    queryKey: queryKeys.documents,
    queryFn: api.listDocuments,
    refetchInterval: (query) => (query.state.data?.some((d) => isInFlight(d.status)) ? POLL_MS : false),
  });
}

export function useDocument(id: string) {
  return useQuery({
    queryKey: queryKeys.document(id),
    queryFn: () => api.getDocument(id),
    refetchInterval: (query) => (query.state.data && isInFlight(query.state.data.status) ? POLL_MS : false),
  });
}

export function useVersion(id: string, number: number | null) {
  return useQuery({
    queryKey: queryKeys.version(id, number ?? 0),
    queryFn: () => api.getVersion(id, number ?? 0),
    enabled: number !== null,
    refetchInterval: (query) => (query.state.data && isInFlight(query.state.data.status) ? POLL_MS : false),
  });
}

function toSummary(doc: UploadResponse): DocumentSummaryDto {
  const v = doc.currentVersion;
  return {
    id: doc.id,
    type: doc.type,
    title: doc.title,
    createdAt: doc.createdAt,
    updatedAt: v.createdAt,
    status: doc.status,
    currentVersion: {
      id: v.id,
      number: v.number,
      status: v.status,
      failureReason: v.failureReason,
      supersededByVersion: v.supersededByVersion,
      createdAt: v.createdAt,
    },
    progress: { pending: 0, approved: 0, corrected: 0, carried_over: 0, gaps: 0, total: 0 },
  };
}

/** Put the new/updated document at the top of the list immediately, then let the server confirm. */
function upsertSummary(client: QueryClient, doc: UploadResponse) {
  client.setQueryData<DocumentSummaryDto[]>(queryKeys.documents, (list) => {
    const summary = toSummary(doc);
    const existing = list?.find((d) => d.id === doc.id);
    const row = existing ? { ...existing, ...summary, progress: existing.progress } : summary;
    return [row, ...(list ?? []).filter((d) => d.id !== doc.id)];
  });
}

export function useCreateDocument() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { file: File; type: DocumentType; title?: string }) => api.createDocument(input),
    onSuccess: (doc) => {
      upsertSummary(client, doc);
      return client.invalidateQueries({ queryKey: queryKeys.documents, exact: true });
    },
  });
}

export function useUploadVersion(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => api.uploadVersion(id, file),
    onSuccess: (doc) => {
      upsertSummary(client, doc);
      return client.invalidateQueries({ queryKey: queryKeys.document(id) });
    },
  });
}

export function useRetry(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api.retry(id),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.document(id) }),
  });
}

/** Retry from the list, where each row has its own document id. */
export function useRetryAny() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.retry(id),
    onSuccess: (_data, id) =>
      Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.documents, exact: true }),
        client.invalidateQueries({ queryKey: queryKeys.document(id) }),
      ]),
  });
}

function applyReview(version: VersionDetailDto, { value, progress }: ReviewResponseDto): VersionDetailDto {
  if (!version.values.some((v) => v.id === value.id)) return version;
  return { ...version, progress, values: version.values.map((v) => (v.id === value.id ? value : v)) };
}

export function useReview(documentId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ valueId, body }: { valueId: string; body: ReviewRequest }) => api.review(valueId, body),
    onSuccess: (response) => {
      client.setQueryData<DocumentDetailDto>(queryKeys.document(documentId), (doc) =>
        doc ? { ...doc, currentVersion: applyReview(doc.currentVersion, response) } : doc,
      );
      client.setQueriesData<VersionDetailDto>({ queryKey: [...queryKeys.document(documentId), 'versions'] }, (v) =>
        v ? applyReview(v, response) : v,
      );
      client.setQueryData<DocumentSummaryDto[]>(queryKeys.documents, (list) =>
        list?.map((d) => (d.id === documentId ? { ...d, progress: response.progress } : d)),
      );
      return client.invalidateQueries({ queryKey: queryKeys.documents, exact: true });
    },
  });
}
