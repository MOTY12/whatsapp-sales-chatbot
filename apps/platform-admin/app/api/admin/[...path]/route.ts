import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
const GET_ROUTES = new Set(['me', 'overview', 'businesses']);
const POST_ROUTES = new Set(['auth/logout']);
const MAX_BODY_BYTES = 32 * 1024;

function errorResponse(message: string, status: number) {
  return NextResponse.json(
    { message },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

async function readOptionalJsonBody(request: NextRequest) {
  const declared = request.headers.get('content-length');
  if (
    declared !== null &&
    (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)
  ) {
    throw new Error('body_too_large');
  }
  if (!request.body) return undefined;
  const contentType = request.headers.get('content-type') ?? '';
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType)) {
    throw new Error('invalid_content_type');
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new Error('body_too_large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    );
  } catch {
    throw new Error('invalid_json');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid_json_shape');
  }
  return JSON.stringify(parsed);
}

async function proxy(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  if (
    path.length === 0 ||
    path.some((part) => !/^[A-Za-z0-9_-]{1,100}$/.test(part))
  ) {
    return errorResponse('Not found.', 404);
  }
  const endpoint = path.join('/');
  if (
    !(request.method === 'GET' && GET_ROUTES.has(endpoint)) &&
    !(request.method === 'POST' && POST_ROUTES.has(endpoint))
  ) {
    return NextResponse.json({ message: 'Not found.' }, { status: 404 });
  }
  const backend = process.env.PLATFORM_ADMIN_BACKEND_ORIGIN;
  if (!backend)
    return errorResponse(
      'Platform administration is temporarily unavailable.',
      503,
    );
  try {
    const base = new URL(backend);
    if (
      base.pathname !== '/' ||
      base.search ||
      base.hash ||
      base.username ||
      base.password
    )
      throw new Error('Invalid backend origin');
    const target = new URL(`/platform/admin/${endpoint}`, base);
    if (request.method === 'GET') target.search = request.nextUrl.search;
    const headers = new Headers({ Accept: 'application/json' });
    const cookie = request.headers.get('cookie');
    if (cookie) headers.set('Cookie', cookie);
    if (request.method === 'POST') {
      const expectedOrigin = process.env.PLATFORM_ADMIN_PUBLIC_ORIGIN;
      const allowed = [
        expectedOrigin,
        ...(process.env.PLATFORM_ADMIN_ALLOWED_ORIGINS ?? '')
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      ];
      if (
        !request.headers.get('origin') ||
        !allowed.includes(request.headers.get('origin')!)
      ) {
        return errorResponse('Invalid request origin.', 403);
      }
      headers.set('Origin', request.headers.get('origin')!);
      const csrf = request.headers.get('x-csrf-token');
      if (!csrf || !/^[A-Za-z0-9_-]{43}$/.test(csrf)) {
        return errorResponse(
          'A valid request-bound CSRF proof is required.',
          403,
        );
      }
      headers.set('X-CSRF-Token', csrf);
    }
    let body: string | undefined;
    if (request.method === 'POST') {
      try {
        body = await readOptionalJsonBody(request);
      } catch (error) {
        const reason = error instanceof Error ? error.message : '';
        const status = reason === 'body_too_large' ? 413 : 400;
        return errorResponse(
          status === 413
            ? 'Request body is too large.'
            : 'A valid JSON object is required.',
          status,
        );
      }
      if (body !== undefined) headers.set('Content-Type', 'application/json');
    }
    const upstream = await fetch(target, {
      method: request.method,
      headers,
      ...(request.method === 'POST' ? { body } : {}),
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    const contentType =
      upstream.headers.get('content-type') ?? 'application/json';
    const response = new NextResponse(
      upstream.status === 204 ? null : await upstream.text(),
      {
        status: upstream.status,
        headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' },
      },
    );
    for (const cookie of upstream.headers.getSetCookie()) {
      response.headers.append('Set-Cookie', cookie);
    }
    return response;
  } catch {
    return errorResponse(
      'Platform administration is temporarily unavailable.',
      503,
    );
  }
}

export const GET = proxy;
export const POST = proxy;
