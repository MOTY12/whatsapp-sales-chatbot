import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import {
  randomBytes,
  createHash,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import {
  resolvePublicAddresses,
  canonicalWebsiteUrl,
} from './website-url-policy';
import { resolveTxt } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { MerchantPrincipal } from '../../Auth/auth.service';
import { MerchantAccess } from '../../Auth/merchant-access.service';
import { websiteKnowledgeConfig } from '../../config/env';
import { WebsiteFetchPolicyService } from './website-fetch-policy.service';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type WebsiteSourceRecord = {
  id: string;
  display_name: string;
  origin: string;
  status: string;
  verification_method: string;
  verified_at: Date | null;
  authorized_at: Date | null;
};
type VerificationInfo = {
  id: string;
  hostname: string;
  origin: string;
  verification_method: string;
  challenge_digest: string;
};
type CrawlResult = { id: string; status: string; created_at: Date };
type WebsitePage = { id: string; status: string; selected: boolean };

@Injectable()
export class WebsiteKnowledgeService {
  constructor(
    private readonly access: MerchantAccess,
    private readonly fetcher: WebsiteFetchPolicyService,
    @InjectDataSource() private readonly database: DataSource,
  ) {}

  private enabled() {
    if (!websiteKnowledgeConfig().enabled)
      throw new ServiceUnavailableException(
        'Website knowledge ingestion is not enabled.',
      );
  }

  list(actor: MerchantPrincipal, businessId: string) {
    this.enabled();
    return this.access.withBusiness<WebsiteSourceRecord[]>(
      actor,
      businessId,
      'knowledge.manage',
      (manager) =>
        manager.query<WebsiteSourceRecord[]>(
          'SELECT * FROM public.kleva_website_source_list()',
        ),
    );
  }

  async create(actor: MerchantPrincipal, businessId: string, body: unknown) {
    this.enabled();
    const input = record(body);
    if (
      typeof input.displayName !== 'string' ||
      input.displayName.trim().length < 1 ||
      input.displayName.trim().length > 120 ||
      typeof input.url !== 'string'
    )
      throw new BadRequestException(
        'Enter a website name and valid HTTPS URL.',
      );
    const displayName = input.displayName.trim();
    const url = canonicalWebsiteUrl(input.url);
    if (isIP(url.hostname.replace(/^\[|\]$/g, '')))
      throw new BadRequestException(
        'Register a public HTTPS hostname rather than an IP address.',
      );
    if (url.pathname !== '/')
      throw new BadRequestException(
        'Register the website origin; add specific pages after verification.',
      );
    const method =
      input.verificationMethod === 'DNS_TXT'
        ? 'DNS_TXT'
        : input.verificationMethod === 'FILE'
          ? 'FILE'
          : null;
    if (!method)
      throw new BadRequestException('Choose DNS TXT or verification file.');
    const challenge = randomBytes(32).toString('base64url');
    const digest = createHash('sha256').update(challenge).digest('hex');
    const sourceId = randomUUID();
    const rows = await this.access.withBusiness<WebsiteSourceRecord[]>(
      actor,
      businessId,
      'knowledge.manage',
      (manager) =>
        manager.query<WebsiteSourceRecord[]>(
          'SELECT * FROM public.kleva_website_source_create($1,$2,$3,$4,$5)',
          [sourceId, displayName, url.origin, method, digest],
        ),
    );
    return {
      ...rows[0],
      verification:
        method === 'DNS_TXT'
          ? {
              type: 'TXT',
              name: `_kleva-verification.${url.hostname}`,
              value: `kleva-verification=${challenge}`,
            }
          : {
              type: 'FILE',
              url: `${url.origin}/.well-known/kleva-verification.txt`,
              value: challenge,
            },
    };
  }

  async verify(
    actor: MerchantPrincipal,
    businessId: string,
    sourceId: string,
    body: unknown,
  ) {
    this.enabled();
    this.assertUuid(sourceId);
    const source = await this.access.withBusiness<VerificationInfo | undefined>(
      actor,
      businessId,
      'knowledge.manage',
      async (manager) => {
        const rows = await manager.query<VerificationInfo[]>(
          'SELECT * FROM public.kleva_website_source_verification_info($1)',
          [sourceId],
        );
        return rows[0];
      },
    );
    if (!source)
      throw new BadRequestException(
        'Website source is not awaiting verification.',
      );
    const challenge = record(body).challenge;
    if (typeof challenge !== 'string' || challenge.length > 100)
      throw new BadRequestException('Verification challenge is invalid.');
    const challengeDigest = createHash('sha256')
      .update(challenge)
      .digest('hex');
    const expected = Buffer.from(source.challenge_digest, 'hex');
    const actual = Buffer.from(challengeDigest, 'hex');
    const challengeMatches =
      expected.length === actual.length && timingSafeEqual(expected, actual);
    let verified = false;
    if (challengeMatches) {
      try {
        await resolvePublicAddresses(source.hostname);
        if (source.verification_method === 'DNS_TXT') {
          const values = await resolveTxt(
            `_kleva-verification.${source.hostname}`,
          );
          verified = values.flat().includes(`kleva-verification=${challenge}`);
        } else {
          const response = await this.fetcher.fetch(
            `${source.origin}/.well-known/kleva-verification.txt`,
            { maxBytes: 4096, maxRedirects: 0, contentTypes: ['text/plain'] },
          );
          verified = response.body.toString('utf8').trim() === challenge;
        }
      } catch {
        verified = false;
      }
    }
    await this.access.withBusiness(actor, businessId, 'knowledge.manage', () =>
      Promise.resolve(undefined),
    );
    const rows = await this.database.transaction<WebsiteSourceRecord[]>(
      async (manager) => {
        await manager.query(
          "SELECT set_config('kleva.business_id',$1,true),set_config('kleva.session_digest',$2,true)",
          [businessId, actor.sessionDigest],
        );
        return manager.query<WebsiteSourceRecord[]>(
          'SELECT * FROM public.kleva_website_source_verify($1,$2,$3)',
          [sourceId, verified, challengeDigest],
        );
      },
    );
    if (!challengeMatches)
      throw new BadRequestException('Verification challenge is invalid.');
    if (!verified)
      throw new BadRequestException(
        'Website control was not verified. Check the DNS record or file and try again.',
      );
    return rows[0];
  }

  async issueChallenge(
    actor: MerchantPrincipal,
    businessId: string,
    sourceId: string,
  ) {
    this.enabled();
    this.assertUuid(sourceId);
    const challenge = randomBytes(32).toString('base64url');
    const digest = createHash('sha256').update(challenge).digest('hex');
    const rows = await this.access.withBusiness<
      Array<{ origin: string; hostname: string; verification_method: string }>
    >(actor, businessId, 'knowledge.manage', (manager) =>
      manager.query<
        { origin: string; hostname: string; verification_method: string }[]
      >('SELECT * FROM public.kleva_website_source_challenge_rotate($1,$2)', [
        sourceId,
        digest,
      ]),
    );
    const source = rows[0];
    if (!source)
      throw new BadRequestException(
        'Website challenge cannot be renewed for this source.',
      );
    return {
      verification:
        source.verification_method === 'DNS_TXT'
          ? {
              type: 'TXT',
              name: `_kleva-verification.${source.hostname}`,
              value: `kleva-verification=${challenge}`,
            }
          : {
              type: 'FILE',
              url: `${source.origin}/.well-known/kleva-verification.txt`,
              value: challenge,
            },
    };
  }

  authorize(
    actor: MerchantPrincipal,
    businessId: string,
    sourceId: string,
    body: unknown,
  ) {
    this.enabled();
    this.assertUuid(sourceId);
    const input = record(body);
    if (input.confirmPermission !== true)
      throw new BadRequestException(
        'Confirm that you are authorized to process this website content.',
      );
    const includePaths = pathArray(input.includePaths, 20);
    const excludePaths = pathArray(input.excludePaths, 100);
    return this.access.withBusiness<WebsiteSourceRecord | undefined>(
      actor,
      businessId,
      'knowledge.manage',
      async (manager) => {
        const rows = await manager.query<WebsiteSourceRecord[]>(
          'SELECT * FROM public.kleva_website_source_authorize($1,$2::jsonb,$3::jsonb,$4)',
          [
            sourceId,
            JSON.stringify(includePaths),
            JSON.stringify(excludePaths),
            'WEBSITE_CONTENT_AUTHORIZATION_V1',
          ],
        );
        return rows[0];
      },
    );
  }

  startCrawl(
    actor: MerchantPrincipal,
    businessId: string,
    sourceId: string,
    key: string | undefined,
    body: unknown,
  ) {
    this.enabled();
    this.assertUuid(sourceId);
    if (!key || !uuidV4.test(key))
      throw new BadRequestException(
        'Idempotency-Key must be a version 4 UUID.',
      );
    const input = record(body);
    const urls = stringArray(input.urls, 20, 2048).map(
      (value) => canonicalWebsiteUrl(value, true).href,
    );
    if (!urls.length && input.discoverSitemap !== true)
      throw new BadRequestException(
        'Add page URLs or request sitemap discovery.',
      );
    const mode = input.mode === 'CRAWL' ? 'CRAWL' : 'DISCOVER';
    return this.access.withBusiness<CrawlResult | undefined>(
      actor,
      businessId,
      'knowledge.manage',
      async (manager) => {
        const rows = await manager.query<CrawlResult[]>(
          'SELECT * FROM public.kleva_website_crawl_start($1,$2,$3::jsonb,$4,$5,$6)',
          [
            key,
            sourceId,
            JSON.stringify(urls),
            input.discoverSitemap === true,
            mode,
            websiteKnowledgeConfig().maxRefreshHours,
          ],
        );
        return rows[0];
      },
    );
  }

  pages(actor: MerchantPrincipal, businessId: string, sourceId: string) {
    this.enabled();
    this.assertUuid(sourceId);
    return this.access.withBusiness<WebsitePage[]>(
      actor,
      businessId,
      'knowledge.manage',
      (manager) =>
        manager.query<WebsitePage[]>(
          'SELECT * FROM public.kleva_website_page_list($1)',
          [sourceId],
        ),
    );
  }

  selectPage(
    actor: MerchantPrincipal,
    businessId: string,
    sourceId: string,
    pageId: string,
    body: unknown,
  ) {
    this.enabled();
    this.assertUuid(sourceId);
    this.assertUuid(pageId);
    const input = record(body);
    if (typeof input.selected !== 'boolean')
      throw new BadRequestException('Page selection must be true or false.');
    const selected = input.selected;
    return this.access.withBusiness<{ selected: boolean }>(
      actor,
      businessId,
      'knowledge.manage',
      async (manager) => {
        const rows = await manager.query<Array<{ changed: boolean }>>(
          'SELECT public.kleva_website_page_select($1,$2,$3) AS changed',
          [sourceId, pageId, selected],
        );
        if (!rows[0]?.changed)
          throw new BadRequestException('Website page was not found.');
        return { selected };
      },
    );
  }

  publishPage(
    actor: MerchantPrincipal,
    businessId: string,
    sourceId: string,
    pageId: string,
  ) {
    this.enabled();
    this.assertUuid(sourceId);
    this.assertUuid(pageId);
    return this.access.withBusiness<WebsitePage | undefined>(
      actor,
      businessId,
      'knowledge.manage',
      async (manager) => {
        const rows = await manager.query<WebsitePage[]>(
          'SELECT * FROM public.kleva_website_page_publish($1,$2)',
          [sourceId, pageId],
        );
        if (!rows.length)
          throw new BadRequestException(
            'Page has no reviewable draft content.',
          );
        return rows[0];
      },
    );
  }

  revoke(actor: MerchantPrincipal, businessId: string, sourceId: string) {
    this.enabled();
    this.assertUuid(sourceId);
    return this.access.withBusiness<{ revoked: boolean }>(
      actor,
      businessId,
      'knowledge.manage',
      async (manager) => {
        const rows = await manager.query<Array<{ revoked: boolean }>>(
          'SELECT public.kleva_website_source_revoke($1) AS revoked',
          [sourceId],
        );
        if (!rows[0]?.revoked)
          throw new BadRequestException('Website source was not found.');
        return { revoked: true };
      },
    );
  }

  private assertUuid(value: string) {
    if (!uuid.test(value))
      throw new BadRequestException('Invalid website source identifier.');
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function stringArray(
  value: unknown,
  limit: number,
  maxLength: number,
): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > limit ||
    value.some(
      (entry) =>
        typeof entry !== 'string' || !entry.trim() || entry.length > maxLength,
    )
  )
    throw new BadRequestException('Website page selection is invalid.');
  return [...new Set(value.map((entry) => (entry as string).trim()))];
}
function pathArray(value: unknown, limit: number): string[] {
  const paths = stringArray(value, limit, 256);
  if (
    paths.some(
      (path) =>
        !path.startsWith('/') ||
        path.startsWith('//') ||
        /[?#\\]/.test(path) ||
        [...path].some((character) => {
          const code = character.charCodeAt(0);
          return code < 32 || code === 127;
        }) ||
        path.split('/').some((segment) => segment === '.' || segment === '..'),
    )
  )
    throw new BadRequestException('Website path scope is invalid.');
  return paths;
}
