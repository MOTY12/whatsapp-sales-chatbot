import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
const GET_ROUTES = new Set([
  'me',
  'overview',
  'businesses',
  'packages',
  'finance/overview',
]);
const POST_ROUTES = new Set(['auth/logout', 'packages', 'invoices']);
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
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
  if (size === 0) return undefined;
  const contentType = request.headers.get('content-type') ?? '';
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType)) {
    throw new Error('invalid_content_type');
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
  const packageReadPath =
    path.length === 2 && path[0] === 'packages' && UUID.test(path[1]);
  const packageSubresourceReadPath =
    path.length === 3 &&
    path[0] === 'packages' &&
    UUID.test(path[1]) &&
    ['versions', 'audit'].includes(path[2]);
  const packageVersionsPath =
    path.length === 3 &&
    path[0] === 'packages' &&
    UUID.test(path[1]) &&
    path[2] === 'versions';
  const packageApprovalPath =
    path.length === 5 &&
    path[0] === 'packages' &&
    UUID.test(path[1]) &&
    path[2] === 'versions' &&
    UUID.test(path[3]) &&
    path[4] === 'approve';
  const packageReauthPath =
    path.length === 6 &&
    path[0] === 'packages' &&
    UUID.test(path[1]) &&
    path[2] === 'versions' &&
    UUID.test(path[3]) &&
    path[4] === 'approval' &&
    path[5] === 'reauth';
  const invoiceListPath = path.length === 1 && path[0] === 'invoices';
  const invoiceEnrollmentsPath =
    path.length === 2 && path[0] === 'invoices' && path[1] === 'enrollments';
  const invoiceDetailPath =
    path.length === 2 && path[0] === 'invoices' && UUID.test(path[1]);
  const invoiceSubresourceReadPath =
    path.length === 3 &&
    path[0] === 'invoices' &&
    UUID.test(path[1]) &&
    ['payments', 'payment-intents'].includes(path[2]);
  const invoiceIssuePath =
    path.length === 3 &&
    path[0] === 'invoices' &&
    UUID.test(path[1]) &&
    path[2] === 'issue';
  const invoiceIssueReauthPath =
    path.length === 4 &&
    path[0] === 'invoices' &&
    UUID.test(path[1]) &&
    path[2] === 'issue' &&
    path[3] === 'reauth';
  if (
    !(
      request.method === 'GET' &&
      (GET_ROUTES.has(endpoint) ||
        packageReadPath ||
        packageSubresourceReadPath ||
        invoiceListPath ||
        invoiceEnrollmentsPath ||
        invoiceDetailPath ||
        invoiceSubresourceReadPath)
    ) &&
    !(
      request.method === 'POST' &&
      (POST_ROUTES.has(endpoint) ||
        packageVersionsPath ||
        packageApprovalPath ||
        packageReauthPath ||
        invoiceIssuePath ||
        invoiceIssueReauthPath)
    )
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
      if (
        endpoint !== 'auth/logout' &&
        !packageReauthPath &&
        !invoiceIssueReauthPath
      ) {
        const idempotencyKey = request.headers.get('idempotency-key') ?? '';
        if (
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            idempotencyKey,
          )
        ) {
          return errorResponse('A valid idempotency key is required.', 400);
        }
        headers.set('Idempotency-Key', idempotencyKey);
      }
      if (packageApprovalPath || invoiceIssuePath) {
        const secure =
          process.env.PLATFORM_ADMIN_PUBLIC_ORIGIN?.startsWith('https://') ===
          true;
        const proofName = `${secure ? '__Host-' : ''}kleva_platform_admin_approval`;
        const proof = request.cookies.get(proofName)?.value ?? '';
        if (packageApprovalPath && !/^[A-Za-z0-9_-]{43}$/.test(proof))
          return errorResponse('Recent authentication is required.', 403);
        if (/^[A-Za-z0-9_-]{43}$/.test(proof))
          headers.set('X-Approval-Proof', proof);
      }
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
    if (packageApprovalPath || invoiceIssuePath) {
      const secure =
        process.env.PLATFORM_ADMIN_PUBLIC_ORIGIN?.startsWith('https://') ===
        true;
      response.headers.append(
        'Set-Cookie',
        `${secure ? '__Host-' : ''}kleva_platform_admin_approval=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`,
      );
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
