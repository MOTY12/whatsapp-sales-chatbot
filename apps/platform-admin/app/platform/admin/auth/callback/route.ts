import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const backend = process.env.PLATFORM_ADMIN_BACKEND_ORIGIN;
  if (!backend)
    return NextResponse.redirect(new URL('/?error=sign_in', request.url), 303);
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
    const target = new URL('/platform/admin/auth/callback', base);
    target.search = request.nextUrl.search;
    const upstream = await fetch(target, {
      headers: {
        ...(request.headers.get('cookie')
          ? { Cookie: request.headers.get('cookie')! }
          : {}),
      },
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    const location = upstream.headers.get('location');
    const safeLocation = location
      ? new URL(location)
      : new URL('/?error=sign_in', request.url);
    if (
      safeLocation.origin !== request.nextUrl.origin ||
      !(
        ['/admin', '/'].includes(safeLocation.pathname) ||
        /^\/admin\/(?:packages|invoices)\/[0-9a-f-]{36}$/i.test(
          safeLocation.pathname,
        )
      )
    )
      throw new Error('Unexpected callback redirect');
    const response = NextResponse.redirect(safeLocation, 303);
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    for (const cookie of upstream.headers.getSetCookie())
      response.headers.append('Set-Cookie', cookie);
    return response;
  } catch {
    return NextResponse.redirect(new URL('/?error=sign_in', request.url), 303);
  }
}
