import type { ApiErrorBody } from '@parse/contracts';
import type { NextRequest } from 'next/server';

// Read at request time (not inlined at build) so one image works against any API address.
export const dynamic = 'force-dynamic';

/** Hop-by-hop headers describe a single connection and must not be forwarded. */
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer'];

type Context = { params: Promise<{ path: string[] }> };

async function proxy(request: NextRequest, { params }: Context): Promise<Response> {
  const { path } = await params;
  const base = (process.env.API_INTERNAL_URL ?? 'http://localhost:4000').replace(/\/+$/, '');
  const target = `${base}/${path.map(encodeURIComponent).join('/')}${request.nextUrl.search}`;

  const headers = new Headers(request.headers);
  for (const name of ['host', 'accept-encoding', ...HOP_BY_HOP]) headers.delete(name);

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  // `duplex: 'half'` is required by Node's fetch to stream a request body (multipart uploads) without buffering it.
  const init: RequestInit & { duplex?: 'half' } = {
    method: request.method,
    headers,
    body: hasBody ? request.body : undefined,
    duplex: hasBody ? 'half' : undefined,
    redirect: 'manual',
    cache: 'no-store',
    signal: request.signal,
  };

  let upstream: Response;
  try {
    upstream = await fetch(target, init);
  } catch {
    const body: ApiErrorBody = {
      error: { code: 'api_unreachable', message: 'The extraction API is not reachable. Check that it is running.' },
    };
    return Response.json(body, { status: 502 });
  }

  const responseHeaders = new Headers(upstream.headers);
  // fetch already decoded the body, so the upstream encoding/length no longer describe what we send.
  for (const name of ['content-encoding', 'content-length', ...HOP_BY_HOP]) responseHeaders.delete(name);

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE, proxy as HEAD };
