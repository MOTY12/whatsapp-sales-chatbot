import { NextRequest, NextResponse } from 'next/server';
import { isAllowedDashboardOrigin } from '@/lib/dashboard-origins';
import { ApiError, api } from '@/lib/api';

type RouteContext = { params: Promise<{ path: string[] }> };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function failure(error: unknown) {
  if (error instanceof ApiError)
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status: error.status || 503, headers: { 'Cache-Control': 'no-store' } },
    );
  return NextResponse.json(
    {
      error: {
        code: 'unavailable',
        message: 'Kleva could not complete that request. Please try again.',
      },
    },
    { status: 500, headers: { 'Cache-Control': 'no-store' } },
  );
}

function validPath(path: string[]) {
  if (!uuid.test(path[0] ?? '')) return false;
  if (path[1] === 'website') {
    if (path[2] !== 'sources') return false;
    return (
      path.length === 3 ||
      (path.length === 5 &&
        uuid.test(path[3]) &&
        [
          'verify',
          'challenge',
          'authorize',
          'crawl',
          'revoke',
          'pages',
        ].includes(path[4])) ||
      (path.length === 6 &&
        uuid.test(path[3]) &&
        path[4] === 'pages' &&
        uuid.test(path[5])) ||
      (path.length === 7 &&
        uuid.test(path[3]) &&
        path[4] === 'pages' &&
        uuid.test(path[5]) &&
        path[6] === 'publish')
    );
  }
  if (path[1] === 'documents') {
    return (
      path.length === 2 ||
      (path.length === 3 && ['uploads'].includes(path[2])) ||
      (path.length === 4 &&
        uuid.test(path[2]) &&
        [
          'complete',
          'publish',
          'unpublish',
          'index-status',
          'reindex',
        ].includes(path[3]))
    );
  }
  return (
    path.length >= 1 &&
    path.length <= 3 &&
    (path.length === 1 ||
      (uuid.test(path[1]) &&
        (path.length === 2 ||
          ['publish', 'unpublish', 'index-status', 'reindex'].includes(
            path[2],
          ))))
  );
}

export async function GET(_request: NextRequest, context: RouteContext) {
  const { path } = await context.params;
  if (!validPath(path))
    return NextResponse.json(
      { error: { code: 'not_found', message: 'Not found.' } },
      { status: 404 },
    );
  try {
    const result =
      path[1] === 'website' && path.length === 3
        ? await api.websiteKnowledgeSources(path[0])
        : path[1] === 'website' && path.length === 5 && path[4] === 'pages'
          ? await api.websiteKnowledgePages(path[0], path[3])
          : path.length === 1
            ? await api.faqs(path[0])
            : path.length === 2
              ? path[1] === 'documents'
                ? await api.knowledgeDocuments(path[0])
                : await api.faq(path[0], path[1])
              : path.length === 4 &&
                  path[1] === 'documents' &&
                  path[3] === 'index-status'
                ? await api.knowledgeDocumentIndexStatus(path[0], path[2])
                : path.length === 3 && path[2] === 'index-status'
                  ? await api.knowledgeFaqIndexStatus(path[0], path[1])
                  : null;
    if (!result)
      return NextResponse.json(
        { error: { code: 'not_found', message: 'Not found.' } },
        { status: 404 },
      );
    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return failure(error);
  }
}

function validMutation(request: NextRequest) {
  const csrfCookie = request.cookies
    .getAll()
    .find((cookie) => /kleva_csrf$/i.test(cookie.name));
  const sameOrigin = isAllowedDashboardOrigin(request.headers.get('origin'));
  return (
    sameOrigin &&
    !!csrfCookie &&
    request.headers.get('x-csrf-token') === csrfCookie.value
  );
}

export async function POST(request: NextRequest, context: RouteContext) {
  const { path } = await context.params;
  if (!validPath(path))
    return NextResponse.json(
      { error: { code: 'not_found', message: 'Not found.' } },
      { status: 404 },
    );
  if (!validMutation(request))
    return NextResponse.json(
      {
        error: {
          code: 'forbidden',
          message: 'Your session has expired. Sign in again.',
        },
      },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  try {
    if (path[1] === 'website') {
      const body: unknown = await request.json().catch(() => null);
      const input =
        body && typeof body === 'object'
          ? (body as Record<string, unknown>)
          : {};
      if (path.length === 3)
        return NextResponse.json(
          await api.createWebsiteKnowledgeSource(path[0], {
            displayName:
              typeof input.displayName === 'string' ? input.displayName : '',
            url: typeof input.url === 'string' ? input.url : '',
            verificationMethod:
              input.verificationMethod === 'FILE' ? 'FILE' : 'DNS_TXT',
          }),
          { status: 201, headers: { 'Cache-Control': 'no-store' } },
        );
      if (path.length === 5 && path[4] === 'verify')
        return NextResponse.json(
          await api.verifyWebsiteKnowledgeSource(
            path[0],
            path[3],
            typeof input.challenge === 'string' ? input.challenge : '',
          ),
          { headers: { 'Cache-Control': 'no-store' } },
        );
      if (path.length === 5 && path[4] === 'challenge')
        return NextResponse.json(
          await api.renewWebsiteKnowledgeChallenge(path[0], path[3]),
          { headers: { 'Cache-Control': 'no-store' } },
        );
      if (path.length === 5 && path[4] === 'authorize')
        return NextResponse.json(
          await api.authorizeWebsiteKnowledgeSource(path[0], path[3], {
            confirmPermission: input.confirmPermission === true,
            includePaths: Array.isArray(input.includePaths)
              ? input.includePaths.filter(
                  (value): value is string => typeof value === 'string',
                )
              : [],
            excludePaths: Array.isArray(input.excludePaths)
              ? input.excludePaths.filter(
                  (value): value is string => typeof value === 'string',
                )
              : [],
          }),
          { headers: { 'Cache-Control': 'no-store' } },
        );
      if (path.length === 5 && path[4] === 'crawl')
        return NextResponse.json(
          await api.crawlWebsiteKnowledgeSource(
            path[0],
            path[3],
            Array.isArray(input.urls)
              ? input.urls.filter(
                  (value): value is string => typeof value === 'string',
                )
              : [],
            input.discoverSitemap === true,
            request.headers.get('idempotency-key') ?? '',
            input.mode === 'CRAWL' ? 'CRAWL' : 'DISCOVER',
          ),
          { status: 202, headers: { 'Cache-Control': 'no-store' } },
        );
      if (path.length === 7 && path[6] === 'publish')
        return NextResponse.json(
          await api.publishWebsiteKnowledgePage(path[0], path[3], path[5]),
          { headers: { 'Cache-Control': 'no-store' } },
        );
      if (path.length === 5 && path[4] === 'revoke')
        return NextResponse.json(
          await api.revokeWebsiteKnowledgeSource(path[0], path[3]),
          { headers: { 'Cache-Control': 'no-store' } },
        );
    }
    if (path[1] === 'documents') {
      if (path.length === 3 && path[2] === 'uploads') {
        const body = await request.json().catch(() => null);
        const input =
          body && typeof body === 'object'
            ? (body as Record<string, unknown>)
            : {};
        return NextResponse.json(
          await api.createKnowledgeDocumentUpload(
            path[0],
            {
              title: typeof input.title === 'string' ? input.title : '',
              fileName:
                typeof input.fileName === 'string' ? input.fileName : '',
              contentType:
                typeof input.contentType === 'string' ? input.contentType : '',
              sizeBytes:
                typeof input.sizeBytes === 'number' ? input.sizeBytes : 0,
              sha256: typeof input.sha256 === 'string' ? input.sha256 : '',
            },
            request.headers.get('idempotency-key') ?? '',
          ),
          { status: 201, headers: { 'Cache-Control': 'no-store' } },
        );
      }
      if (path.length === 4 && path[3] === 'complete')
        return NextResponse.json(
          await api.completeKnowledgeDocumentUpload(path[0], path[2]),
          { headers: { 'Cache-Control': 'no-store' } },
        );
      if (path.length === 4 && ['publish', 'unpublish'].includes(path[3]))
        return NextResponse.json(
          await (path[3] === 'publish'
            ? api.publishKnowledgeDocument(path[0], path[2])
            : api.unpublishKnowledgeDocument(path[0], path[2])),
          { headers: { 'Cache-Control': 'no-store' } },
        );
      if (path.length === 4 && path[3] === 'reindex')
        return NextResponse.json(
          await api.reindexKnowledgeDocument(
            path[0],
            path[2],
            request.headers.get('idempotency-key') ?? '',
          ),
          { status: 202, headers: { 'Cache-Control': 'no-store' } },
        );
      return NextResponse.json(
        { error: { code: 'not_found', message: 'Not found.' } },
        { status: 404 },
      );
    }
    if (path.length === 1) {
      const key = request.headers.get('idempotency-key') ?? '';
      if (!uuidV4.test(key))
        return NextResponse.json(
          {
            error: {
              code: 'validation',
              message:
                'A new FAQ could not be submitted. Refresh and try again.',
            },
          },
          { status: 400 },
        );
      const body: unknown = await request.json().catch(() => null);
      const question =
        body &&
        typeof body === 'object' &&
        'question' in body &&
        typeof body.question === 'string'
          ? body.question
          : '';
      const answer =
        body &&
        typeof body === 'object' &&
        'answer' in body &&
        typeof body.answer === 'string'
          ? body.answer
          : '';
      return NextResponse.json(
        await api.createFaq(path[0], question, answer, key),
        { status: 201, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (path.length === 3 && path[2] === 'publish')
      return NextResponse.json(await api.publishFaq(path[0], path[1]), {
        headers: { 'Cache-Control': 'no-store' },
      });
    if (path.length === 3 && path[2] === 'unpublish')
      return NextResponse.json(await api.unpublishFaq(path[0], path[1]), {
        headers: { 'Cache-Control': 'no-store' },
      });
    if (path.length === 3 && path[2] === 'reindex')
      return NextResponse.json(
        await api.reindexKnowledgeFaq(
          path[0],
          path[1],
          request.headers.get('idempotency-key') ?? '',
        ),
        {
          status: 202,
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    return NextResponse.json(
      { error: { code: 'not_found', message: 'Not found.' } },
      { status: 404 },
    );
  } catch (error) {
    return failure(error);
  }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const { path } = await context.params;
  if (
    !validPath(path) ||
    (path.length !== 2 &&
      !(path[1] === 'website' && path.length === 6 && path[4] === 'pages'))
  )
    return NextResponse.json(
      { error: { code: 'not_found', message: 'Not found.' } },
      { status: 404 },
    );
  if (!validMutation(request))
    return NextResponse.json(
      {
        error: {
          code: 'forbidden',
          message: 'Your session has expired. Sign in again.',
        },
      },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  try {
    const body: unknown = await request.json().catch(() => null);
    const input =
      body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    if (path[1] === 'website')
      return NextResponse.json(
        await api.selectWebsiteKnowledgePage(
          path[0],
          path[3],
          path[5],
          input.selected === true,
        ),
        { headers: { 'Cache-Control': 'no-store' } },
      );
    return NextResponse.json(
      await api.updateFaq(
        path[0],
        path[1],
        typeof input.question === 'string' ? input.question : '',
        typeof input.answer === 'string' ? input.answer : '',
        typeof input.expectedRevision === 'number' ? input.expectedRevision : 0,
      ),
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return failure(error);
  }
}
