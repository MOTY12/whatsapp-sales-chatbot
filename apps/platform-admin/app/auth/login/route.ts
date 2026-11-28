import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  const backend = process.env.PLATFORM_ADMIN_BACKEND_ORIGIN;
  if (!backend)
    return NextResponse.json(
      { message: 'Sign-in is temporarily unavailable.' },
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
    const upstream = await fetch(new URL('/platform/admin/auth/login', base), {
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    const response = new NextResponse(null, {
      status: upstream.status,
      headers: { 'Cache-Control': 'no-store' },
    });
    const location = upstream.headers.get('location');
    if (location) response.headers.set('Location', location);
    for (const cookie of upstream.headers.getSetCookie())
      response.headers.append('Set-Cookie', cookie);
    return response;
  } catch {
    return NextResponse.json(
      { message: 'Sign-in is temporarily unavailable.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
