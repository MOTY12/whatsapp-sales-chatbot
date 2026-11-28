import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
const GET_ROUTES = new Set(['me', 'overview', 'businesses']);
const POST_ROUTES = new Set(['auth/logout']);

async function proxy(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  const endpoint = path.join('/');
  if (
    !(request.method === 'GET' && GET_ROUTES.has(endpoint)) &&
    !(request.method === 'POST' && POST_ROUTES.has(endpoint))
  ) {
    return NextResponse.json({ message: 'Not found.' }, { status: 404 });
  }
  const backend = process.env.PLATFORM_ADMIN_BACKEND_ORIGIN;
  if (!backend)
    return NextResponse.json(
      { message: 'Platform administration is temporarily unavailable.' },
      { status: 503 },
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
        return NextResponse.json(
          { message: 'Invalid request origin.' },
          { status: 403 },
        );
      }
      headers.set('Origin', request.headers.get('origin')!);
      const csrf = request.headers.get('x-csrf-token');
      if (!csrf || !/^[A-Za-z0-9_-]{43}$/.test(csrf)) {
        return NextResponse.json(
          { message: 'A valid request-bound CSRF proof is required.' },
          { status: 403 },
        );
      }
      headers.set('X-CSRF-Token', csrf);
    }
    const upstream = await fetch(target, {
      method: request.method,
      headers,
      ...(request.method === 'POST' ? { body: '' } : {}),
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
    return NextResponse.json(
      { message: 'Platform administration is temporarily unavailable.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

export const GET = proxy;
export const POST = proxy;
