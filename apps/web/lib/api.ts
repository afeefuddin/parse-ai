import type {
  ApiErrorBody,
  DocumentDetailDto,
  DocumentSummaryDto,
  DocumentType,
  ReviewRequest,
  ReviewResponseDto,
  VersionDetailDto,
} from '@parse/contracts';

/**
 * The browser calls the API directly. By default it is on port 4000 of whichever host served this page,
 * so the same build works on localhost, a LAN address or Tailscale. NEXT_PUBLIC_API_URL (read at build) overrides it.
 */
function apiBase(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL;
  if (configured) return configured.replace(/\/+$/, '');
  return `${window.location.protocol}//${window.location.hostname}:4000`;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function isApiErrorBody(body: unknown): body is ApiErrorBody {
  if (typeof body !== 'object' || body === null || !('error' in body)) return false;
  const error = (body as { error: unknown }).error;
  return typeof error === 'object' && error !== null && typeof (error as { message: unknown }).message === 'string';
}

async function toApiError(response: Response): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null);
  if (isApiErrorBody(body)) {
    return new ApiError(response.status, body.error.code, body.error.message, body.error.details);
  }
  return new ApiError(response.status, 'http_error', `Request failed with status ${response.status}.`);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}${path}`, { ...init, headers: { Accept: 'application/json', ...init?.headers } });
  } catch {
    throw new ApiError(0, 'network_error', 'Could not reach the server. Check your connection and try again.');
  }
  if (!response.ok) throw await toApiError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function json(body: unknown): RequestInit {
  return { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };
}

const doc = (id: string) => `/documents/${encodeURIComponent(id)}`;

/**
 * Upload responses are typed as the detail DTO; callers only rely on the fields it shares with
 * DocumentSummaryDto (id, type, title, createdAt, status, currentVersion).
 */
export type UploadResponse = Pick<DocumentDetailDto, 'id' | 'type' | 'title' | 'createdAt' | 'status'> & {
  currentVersion: DocumentDetailDto['currentVersion'] | DocumentSummaryDto['currentVersion'];
};

export const api = {
  listDocuments: () => request<DocumentSummaryDto[]>('/documents'),

  getDocument: (id: string) => request<DocumentDetailDto>(doc(id)),

  getVersion: (id: string, number: number) => request<VersionDetailDto>(`${doc(id)}/versions/${number}`),

  createDocument: (input: { file: File; type: DocumentType; title?: string }) => {
    const form = new FormData();
    form.set('type', input.type);
    if (input.title) form.set('title', input.title);
    form.set('file', input.file);
    return request<UploadResponse>('/documents', { method: 'POST', body: form });
  },

  uploadVersion: (id: string, file: File) => {
    const form = new FormData();
    form.set('file', file);
    return request<UploadResponse>(`${doc(id)}/versions`, { method: 'POST', body: form });
  },

  retry: (id: string) => request<unknown>(`${doc(id)}/retry`, { method: 'POST' }),

  review: (valueId: string, body: ReviewRequest) =>
    request<ReviewResponseDto>(`/values/${encodeURIComponent(valueId)}/review`, json(body)),
};

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}
