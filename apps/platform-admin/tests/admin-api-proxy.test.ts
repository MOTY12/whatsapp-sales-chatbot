import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, POST } from '../app/api/admin/[...path]/route';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('platform-admin API proxy', () => {
  it('does not proxy unapproved routes', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const response = await GET(
      new NextRequest('http://localhost:3004/api/admin/operators'),
      { params: Promise.resolve({ path: ['operators'] }) },
    );
    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects non-allowlisted mutation origins before forwarding', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    vi.stubEnv('PLATFORM_ADMIN_PUBLIC_ORIGIN', 'http://localhost:3004');
    vi.stubEnv('PLATFORM_ADMIN_ALLOWED_ORIGINS', '');
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const response = await POST(
      new NextRequest('http://localhost:3004/api/admin/auth/logout', {
        method: 'POST',
        headers: { origin: 'https://attacker.example' },
      }),
      { params: Promise.resolve({ path: ['auth', 'logout'] }) },
    );
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards only allowlisted logout with session cookie and same origin proof', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    vi.stubEnv('PLATFORM_ADMIN_PUBLIC_ORIGIN', 'http://localhost:3004');
    vi.stubEnv('PLATFORM_ADMIN_ALLOWED_ORIGINS', '');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 204,
        headers: {
          'Set-Cookie':
            'kleva_platform_admin_session=; Path=/; Max-Age=0; HttpOnly',
        },
      }),
    );
    const response = await POST(
      new NextRequest('http://localhost:3004/api/admin/auth/logout', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3004',
          'x-csrf-token': 'A'.repeat(43),
          cookie:
            'kleva_platform_admin_session=sensitive-session; kleva_platform_admin_csrf=opaque-csrf',
        },
      }),
      { params: Promise.resolve({ path: ['auth', 'logout'] }) },
    );
    expect(response.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [, init] = fetchMock.mock.calls[0];
    const headers = new Headers(init?.headers);
    expect(headers.get('origin')).toBe('http://localhost:3004');
    expect(headers.get('x-csrf-token')).toBe('A'.repeat(43));
    expect(headers.get('cookie')).toContain(
      'kleva_platform_admin_session=sensitive-session',
    );
    expect(response.headers.getSetCookie()).toContain(
      'kleva_platform_admin_session=; Path=/; Max-Age=0; HttpOnly',
    );
  });

  it('does not treat the automatically attached CSRF cookie as request proof', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    vi.stubEnv('PLATFORM_ADMIN_PUBLIC_ORIGIN', 'http://localhost:3004');
    vi.stubEnv('PLATFORM_ADMIN_ALLOWED_ORIGINS', '');
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const response = await POST(
      new NextRequest('http://localhost:3004/api/admin/auth/logout', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3004',
          cookie: 'kleva_platform_admin_csrf=opaque-csrf',
        },
      }),
      { params: Promise.resolve({ path: ['auth', 'logout'] }) },
    );
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects malformed explicit CSRF proofs before forwarding', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    vi.stubEnv('PLATFORM_ADMIN_PUBLIC_ORIGIN', 'http://localhost:3004');
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const response = await POST(
      new NextRequest('http://localhost:3004/api/admin/auth/logout', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3004',
          'x-csrf-token': 'invalid',
        },
      }),
      { params: Promise.resolve({ path: ['auth', 'logout'] }) },
    );
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
