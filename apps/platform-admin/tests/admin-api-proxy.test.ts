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

  it('rejects malformed dynamic route segments before forwarding', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const response = await GET(
      new NextRequest('http://localhost:3004/api/admin/businesses/%2fadmin'),
      { params: Promise.resolve({ path: ['businesses', '%2fadmin'] }) },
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

  it('forwards bounded JSON bodies only for an allowlisted mutation', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    vi.stubEnv('PLATFORM_ADMIN_PUBLIC_ORIGIN', 'http://localhost:3004');
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 204 }));
    const response = await POST(
      new NextRequest('http://localhost:3004/api/admin/auth/logout', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3004',
          'x-csrf-token': 'A'.repeat(43),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reason: 'operator requested logout' }),
      }),
      { params: Promise.resolve({ path: ['auth', 'logout'] }) },
    );
    expect(response.status).toBe(204);
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.body).toBe('{"reason":"operator requested logout"}');
    expect(new Headers(init?.headers).get('content-type')).toBe(
      'application/json',
    );
  });

  it('rejects oversized and malformed JSON bodies before forwarding', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    vi.stubEnv('PLATFORM_ADMIN_PUBLIC_ORIGIN', 'http://localhost:3004');
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const oversized = await POST(
      new NextRequest('http://localhost:3004/api/admin/auth/logout', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3004',
          'x-csrf-token': 'A'.repeat(43),
          'content-type': 'application/json',
          'content-length': String(32 * 1024 + 1),
        },
        body: '{}',
      }),
      { params: Promise.resolve({ path: ['auth', 'logout'] }) },
    );
    expect(oversized.status).toBe(413);
    expect(oversized.headers.get('cache-control')).toBe('no-store');

    const malformed = await POST(
      new NextRequest('http://localhost:3004/api/admin/auth/logout', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3004',
          'x-csrf-token': 'A'.repeat(43),
          'content-type': 'application/json',
        },
        body: '{not-json',
      }),
      { params: Promise.resolve({ path: ['auth', 'logout'] }) },
    );
    expect(malformed.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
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

  it('allows package reads only for valid UUID segments', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ id: 'package' }));
    const invalid = await GET(
      new NextRequest('http://localhost:3004/api/admin/packages/not-a-uuid'),
      { params: Promise.resolve({ path: ['packages', 'not-a-uuid'] }) },
    );
    expect(invalid.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
    const valid = await GET(
      new NextRequest(
        'http://localhost:3004/api/admin/packages/123e4567-e89b-42d3-a456-426614174000',
      ),
      {
        params: Promise.resolve({
          path: ['packages', '123e4567-e89b-42d3-a456-426614174000'],
        }),
      },
    );
    expect(valid.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('requires an idempotency key for package writes and never accepts proof from a request header', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    vi.stubEnv('PLATFORM_ADMIN_PUBLIC_ORIGIN', 'https://admin.example.test');
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const base = {
      origin: 'https://admin.example.test',
      'x-csrf-token': 'A'.repeat(43),
    };
    const missingKey = await POST(
      new NextRequest('https://admin.example.test/api/admin/packages', {
        method: 'POST',
        headers: { ...base, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Demo' }),
      }),
      { params: Promise.resolve({ path: ['packages'] }) },
    );
    expect(missingKey.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();

    const noCookieProof = await POST(
      new NextRequest(
        'https://admin.example.test/api/admin/packages/123e4567-e89b-42d3-a456-426614174000/versions/123e4567-e89b-42d3-a456-426614174001/approve',
        {
          method: 'POST',
          headers: {
            ...base,
            'idempotency-key': '123e4567-e89b-42d3-a456-426614174002',
            'x-approval-proof': 'A'.repeat(43),
          },
        },
      ),
      {
        params: Promise.resolve({
          path: [
            'packages',
            '123e4567-e89b-42d3-a456-426614174000',
            'versions',
            '123e4567-e89b-42d3-a456-426614174001',
            'approve',
          ],
        }),
      },
    );
    expect(noCookieProof.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards the HttpOnly approval cookie only as the approval proof header', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    vi.stubEnv('PLATFORM_ADMIN_PUBLIC_ORIGIN', 'https://admin.example.test');
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ status: 'APPROVED' }));
    const response = await POST(
      new NextRequest(
        'https://admin.example.test/api/admin/packages/123e4567-e89b-42d3-a456-426614174000/versions/123e4567-e89b-42d3-a456-426614174001/approve',
        {
          method: 'POST',
          headers: {
            origin: 'https://admin.example.test',
            'x-csrf-token': 'A'.repeat(43),
            'idempotency-key': '123e4567-e89b-42d3-a456-426614174002',
            'x-approval-proof': 'attacker-value',
            cookie: `__Host-kleva_platform_admin_approval=${'B'.repeat(43)}`,
          },
        },
      ),
      {
        params: Promise.resolve({
          path: [
            'packages',
            '123e4567-e89b-42d3-a456-426614174000',
            'versions',
            '123e4567-e89b-42d3-a456-426614174001',
            'approve',
          ],
        }),
      },
    );
    expect(response.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0];
    expect(new Headers(init?.headers).get('x-approval-proof')).toBe(
      'B'.repeat(43),
    );
    expect(response.headers.getSetCookie().join(';')).toContain(
      'kleva_platform_admin_approval=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict; Secure',
    );
  });

  it('forwards bounded package JSON and idempotency metadata to the fixed backend route', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    vi.stubEnv('PLATFORM_ADMIN_PUBLIC_ORIGIN', 'http://localhost:3004');
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        Response.json(
          { packageId: '123e4567-e89b-42d3-a456-426614174000' },
          { status: 201 },
        ),
      );
    const body = {
      packageKey: 'website-starter',
      name: 'Website Starter',
      price: '12000.00',
    };
    const response = await POST(
      new NextRequest('http://localhost:3004/api/admin/packages', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3004',
          'x-csrf-token': 'A'.repeat(43),
          'idempotency-key': '123e4567-e89b-42d3-a456-426614174002',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ path: ['packages'] }) },
    );
    expect(response.status).toBe(201);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url instanceof URL ? url.href : url).toBe(
      'http://localhost:3002/platform/admin/packages',
    );
    expect(init?.body).toBe(JSON.stringify(body));
    expect(new Headers(init?.headers).get('idempotency-key')).toBe(
      '123e4567-e89b-42d3-a456-426614174002',
    );
  });

  it('allows only the explicit approval reauthentication route without an idempotency key', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    vi.stubEnv('PLATFORM_ADMIN_PUBLIC_ORIGIN', 'http://localhost:3004');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        authorizationUrl: 'https://identity.example.test/authorize',
      }),
    );
    const path = [
      'packages',
      '123e4567-e89b-42d3-a456-426614174000',
      'versions',
      '123e4567-e89b-42d3-a456-426614174001',
      'approval',
      'reauth',
    ];
    const response = await POST(
      new NextRequest(`http://localhost:3004/api/admin/${path.join('/')}`, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3004',
          'x-csrf-token': 'A'.repeat(43),
        },
      }),
      { params: Promise.resolve({ path }) },
    );
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [, init] = fetchMock.mock.calls[0];
    expect(new Headers(init?.headers).has('idempotency-key')).toBe(false);
  });

  it('allows invoice reads only on the explicit invoice allowlist', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ items: [] }));
    const response = await GET(
      new NextRequest('http://localhost:3004/api/admin/invoices'),
      { params: Promise.resolve({ path: ['invoices'] }) },
    );
    expect(response.status).toBe(200);
    const invalid = await GET(
      new NextRequest('http://localhost:3004/api/admin/invoices/not-a-uuid'),
      { params: Promise.resolve({ path: ['invoices', 'not-a-uuid'] }) },
    );
    expect(invalid.status).toBe(404);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('forwards invoice issue proof only from the HttpOnly cookie and clears it after use', async () => {
    vi.stubEnv('PLATFORM_ADMIN_BACKEND_ORIGIN', 'http://localhost:3002');
    vi.stubEnv('PLATFORM_ADMIN_PUBLIC_ORIGIN', 'https://admin.example.test');
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        Response.json({ invoiceId: 'invoice', status: 'ISSUED' }),
      );
    const response = await POST(
      new NextRequest(
        'https://admin.example.test/api/admin/invoices/123e4567-e89b-42d3-a456-426614174000/issue',
        {
          method: 'POST',
          headers: {
            origin: 'https://admin.example.test',
            'x-csrf-token': 'A'.repeat(43),
            'idempotency-key': '123e4567-e89b-42d3-a456-426614174002',
            'content-type': 'application/json',
            cookie: `__Host-kleva_platform_admin_approval=${'B'.repeat(43)}`,
          },
          body: JSON.stringify({
            invoiceId: '123e4567-e89b-42d3-a456-426614174000',
            snapshot: {},
          }),
        },
      ),
      {
        params: Promise.resolve({
          path: ['invoices', '123e4567-e89b-42d3-a456-426614174000', 'issue'],
        }),
      },
    );
    expect(response.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0];
    const headers = new Headers(init?.headers);
    expect(headers.get('x-approval-proof')).toBe('B'.repeat(43));
    expect(response.headers.getSetCookie().join(';')).toContain(
      '__Host-kleva_platform_admin_approval=; Path=/; Max-Age=0',
    );
  });
});
