import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { createHash } from 'node:crypto';
import type { OutboxOperation } from '../../database/entities/outbox-operation.entity';
import { PermanentJobFailure } from '../../jobs/outbox.store';
import { websiteKnowledgeConfig } from '../../config/env';
import { WebsiteFetchPolicyService } from './website-fetch-policy.service';
import {
  extractWebsiteContent,
  parseRobots,
  parseSitemapXml,
  robotsAllows,
} from './website-content-extractor';
import { canonicalWebsiteUrl } from './website-url-policy';

type CrawlJob = {
  run_id: string;
  business_id: string;
  source_id: string;
  origin: string;
  authorization_version: number;
  include_paths: string[];
  exclude_paths: string[];
  mode: 'DISCOVER' | 'CRAWL';
  initial_urls: string[];
  discover_sitemap: boolean;
};
type Page = {
  page_id: string;
  canonical_url: string;
  depth: number;
  selected: boolean;
};
const uuid = /^[0-9a-f-]{36}$/i;
const blockedPath =
  /\/(?:login|log-in|register|signup|sign-up|account|checkout|cart|admin|search|password-reset|reset-password|portal)(?:\/|$)/i;

@Injectable()
export class WebsiteCrawlWorkerService {
  private readonly logger = new Logger(WebsiteCrawlWorkerService.name);
  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly fetcher: WebsiteFetchPolicyService,
  ) {}

  async execute(operation: Readonly<OutboxOperation>): Promise<void> {
    const runId = operation.metadata?.runId;
    if (typeof runId !== 'string' || !uuid.test(runId))
      throw new PermanentJobFailure('INVALID_WEBSITE_CRAWL_REFERENCE');
    const runner = this.database.createQueryRunner();
    await runner.connect();
    const locks: string[] = [];
    let runLockOwned = false;
    try {
      if (!(await this.tryLock(runner, `website-crawl-run:${runId}`, locks)))
        throw new Error('WEBSITE_CRAWL_RUN_BUSY');
      runLockOwned = true;
      const [job] = (await runner.query(
        'SELECT * FROM public.kleva_website_crawl_job_read($1)',
        [runId],
      )) as CrawlJob[];
      if (!job) return;
      if (!websiteKnowledgeConfig().enabled) {
        await runner.query('SELECT public.kleva_website_crawl_finish($1,$2)', [
          runId,
          'FEATURE_DISABLED',
        ]);
        throw new PermanentJobFailure('FEATURE_DISABLED');
      }
      let globalSlot = false;
      for (
        let slot = 0;
        slot < websiteKnowledgeConfig().globalConcurrency;
        slot += 1
      ) {
        if (await this.tryLock(runner, `website-crawl-global:${slot}`, locks)) {
          globalSlot = true;
          break;
        }
      }
      if (!globalSlot) throw new Error('WEBSITE_GLOBAL_CONCURRENCY_LIMIT');
      // Serialize runs for an origin across replicas. The configured per-origin
      // concurrency is an upper bound; one active run preserves the request
      // interval even when different worker processes handle successive jobs.
      if (
        !(await this.tryLock(
          runner,
          `website-crawl-origin:${job.origin}`,
          locks,
        ))
      )
        throw new Error('WEBSITE_ORIGIN_BUSY');
      await new Promise((resolve) =>
        setTimeout(resolve, websiteKnowledgeConfig().minRequestIntervalMs),
      );
      await this.crawl(job);
      await runner.query('SELECT public.kleva_website_crawl_finish($1,NULL)', [
        runId,
      ]);
    } catch (error) {
      const category = safeCategory(error);
      if (runLockOwned)
        await runner
          .query('SELECT public.kleva_website_crawl_finish($1,$2)', [
            runId,
            category,
          ])
          .catch(() => undefined);
      this.logger.warn({ event: 'knowledge.website.crawl_failed', category });
      if (error instanceof PermanentJobFailure) throw error;
      throw new Error(`WEBSITE_CRAWL_${category}`);
    } finally {
      for (const key of locks.reverse())
        await runner
          .query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [key])
          .catch(() => undefined);
      await runner.release();
    }
  }

  private async tryLock(
    runner: ReturnType<DataSource['createQueryRunner']>,
    key: string,
    acquired: string[],
  ): Promise<boolean> {
    const rows = (await runner.query(
      'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS acquired',
      [key],
    )) as Array<{ acquired: boolean }>;
    if (rows[0]?.acquired) acquired.push(key);
    return rows[0]?.acquired === true;
  }

  private async crawl(job: CrawlJob): Promise<void> {
    const config = websiteKnowledgeConfig();
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.maxDurationMs);
    timer.unref();
    const byteBudget = { total: 0 };
    let characters = 0;
    let requests = 0;
    let delayMs = config.minRequestIntervalMs;
    const pending = new Map<string, number>();
    const seenSitemaps = new Set<string>();
    let robotsRules: ReturnType<typeof parseRobots>;
    try {
      await this.assertAuthorized(job.run_id);
      const robots = await this.fetcher.fetch(`${job.origin}/robots.txt`, {
        maxBytes: 512000,
        maxRedirects: 0,
        signal: controller.signal,
        contentTypes: ['text/plain'],
        allowStatuses: [404],
      });
      byteBudget.total += robots.body.length;
      robotsRules =
        robots.status === 404
          ? { allowed: true, sitemaps: [], rules: [] }
          : parseRobots(robots.body.toString('utf8'), '/');
      delayMs = Math.max(delayMs, robotsRules.crawlDelayMs ?? 0);
      if (job.discover_sitemap) {
        const sitemapUrls = robotsRules.sitemaps.length
          ? robotsRules.sitemaps
          : [`${job.origin}/sitemap.xml`];
        for (const sitemap of sitemapUrls.slice(0, 20))
          await this.readSitemap(
            job.run_id,
            sitemap,
            job.origin,
            controller.signal,
            seenSitemaps,
            pending,
            0,
            config.maxDiscoveredUrls,
            config.maxSitemapDepth,
            delayMs,
            byteBudget,
          );
      }
      for (const raw of job.initial_urls)
        this.discover(raw, 0, job, pending, config.maxDiscoveredUrls);
      if (!pending.size) {
        const queued = await this.database.query<Page[]>(
          'SELECT * FROM public.kleva_website_crawl_queue($1)',
          [job.run_id],
        );
        for (const page of queued) pending.set(page.canonical_url, page.depth);
      }
      while (
        pending.size &&
        requests < config.maxPages &&
        Date.now() - started < config.maxDurationMs &&
        byteBudget.total < config.maxTotalBytes &&
        characters < config.maxExtractedCharacters
      ) {
        const [urlText, depth] = pending.entries().next().value as [
          string,
          number,
        ];
        pending.delete(urlText);
        const url = canonicalWebsiteUrl(urlText, true);
        if (
          url.origin !== job.origin ||
          !this.inScope(url, job) ||
          !robotsAllows(robotsRules.rules, url.pathname)
        )
          continue;
        const existing = await this.database.query<Page[]>(
          'SELECT * FROM public.kleva_website_page_discover($1,$2,$3)',
          [job.run_id, url.href, depth],
        );
        const page = existing[0];
        if (!page) continue;
        if (job.mode === 'CRAWL' && !page.selected) continue;
        await this.assertAuthorized(job.run_id);
        const response = await this.fetcher.fetch(url.href, {
          signal: controller.signal,
          minIntervalMs: delayMs,
          maxBytes: Math.min(
            config.maxResponseBytes,
            config.maxTotalBytes - byteBudget.total,
          ),
        });
        requests += 1;
        byteBudget.total += response.body.length;
        const html = response.body.toString('utf8');
        const extracted = await extractWebsiteContent(
          html,
          Math.min(50000, config.maxExtractedCharacters - characters),
        );
        const content = extracted.text.slice(0, 50000);
        if (job.mode === 'CRAWL' && content.length < 10)
          throw new PermanentJobFailure('NO_EXTRACTABLE_TEXT');
        if (job.mode === 'CRAWL') characters += content.length;
        const title = extracted.title || extracted.headings[0] || url.hostname;
        const checksum = createHash('sha256')
          .update(`${title}\n${content}`)
          .digest('hex');
        if (job.mode === 'CRAWL') {
          const saved: Array<{ kleva_website_page_save: boolean }> =
            await this.database.query(
              'SELECT public.kleva_website_page_save($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS kleva_website_page_save',
              [
                job.run_id,
                page.page_id,
                title,
                content,
                checksum,
                response.status,
                String(response.headers.etag ?? ''),
                String(response.headers['last-modified'] ?? ''),
                response.body.length,
                'website-text-v1',
              ],
            );
          if (!saved[0]?.kleva_website_page_save)
            throw new PermanentJobFailure('AUTHORIZATION_REVOKED');
        }
        if (job.mode === 'DISCOVER' && depth < config.maxDepth)
          for (const link of extracted.links) {
            try {
              const target = canonicalWebsiteUrl(
                new URL(link, response.url).href,
              );
              if (
                target.origin === job.origin &&
                this.inScope(target, job) &&
                !blockedPath.test(target.pathname) &&
                !pending.has(target.href)
              )
                pending.set(target.href, depth + 1);
            } catch {
              /* ignore malformed and unsafe links */
            }
            if (pending.size >= config.maxDiscoveredUrls) break;
          }
        const discovered: Array<{ canonical_url: string; depth: number }> = [
          ...pending,
        ]
          .slice(0, config.maxDiscoveredUrls)
          .map(([canonical_url, linkDepth]) => ({
            canonical_url,
            depth: linkDepth,
          }));
        for (const item of discovered)
          await this.database.query(
            'SELECT * FROM public.kleva_website_page_discover($1,$2,$3)',
            [job.run_id, item.canonical_url, item.depth],
          );
      }
      if (job.mode === 'CRAWL' && pending.size > 0)
        throw new PermanentJobFailure('CRAWL_BUDGET_REACHED');
    } finally {
      clearTimeout(timer);
    }
  }

  private async readSitemap(
    runId: string,
    raw: string,
    origin: string,
    signal: AbortSignal,
    seen: Set<string>,
    queue: Map<string, number>,
    depth: number,
    maxUrls: number,
    maxDepth: number,
    minIntervalMs: number,
    byteBudget: { total: number },
  ): Promise<void> {
    if (depth > maxDepth || seen.size >= maxUrls || queue.size >= maxUrls)
      return;
    let url: URL;
    try {
      url = canonicalWebsiteUrl(raw);
    } catch {
      return;
    }
    if (url.origin !== origin || seen.has(url.href)) return;
    seen.add(url.href);
    const config = websiteKnowledgeConfig();
    if (byteBudget.total >= config.maxTotalBytes)
      throw new Error('CRAWL_TOTAL_BYTES_LIMIT');
    await this.assertAuthorized(runId);
    const response = await this.fetcher
      .fetch(url.href, {
        maxBytes: Math.min(
          config.maxSitemapBytes,
          config.maxTotalBytes - byteBudget.total,
        ),
        maxRedirects: 0,
        signal,
        minIntervalMs,
        contentTypes: [
          'application/xml',
          'text/xml',
          'application/octet-stream',
          'text/plain',
        ],
      })
      .catch(() => null);
    if (!response) return;
    byteBudget.total += response.body.length;
    const sitemap = parseSitemapXml(response.body.toString('utf8'), maxUrls);
    for (const loc of sitemap.locations) {
      if (queue.size >= maxUrls) break;
      if (sitemap.isIndex)
        await this.readSitemap(
          runId,
          loc,
          origin,
          signal,
          seen,
          queue,
          depth + 1,
          maxUrls,
          maxDepth,
          minIntervalMs,
          byteBudget,
        );
      else {
        try {
          const page = canonicalWebsiteUrl(loc);
          if (page.origin === origin && !blockedPath.test(page.pathname))
            queue.set(page.href, 0);
        } catch {
          /* unsafe URL */
        }
      }
    }
  }

  private discover(
    raw: string,
    depth: number,
    job: CrawlJob,
    queue: Map<string, number>,
    max: number,
  ) {
    if (queue.size >= max) return;
    try {
      const url = canonicalWebsiteUrl(raw, true);
      if (
        url.origin === job.origin &&
        this.inScope(url, job) &&
        !blockedPath.test(url.pathname)
      )
        queue.set(url.href, depth);
    } catch {
      /* invalid URL */
    }
  }

  private inScope(url: URL, job: CrawlJob): boolean {
    if (
      job.exclude_paths.some((path) => pathMatches(url.pathname, path)) ||
      blockedPath.test(url.pathname)
    )
      return false;
    return (
      !job.include_paths.length ||
      job.include_paths.some((path) => pathMatches(url.pathname, path))
    );
  }

  private async assertAuthorized(runId: string) {
    const rows = await this.database.query<CrawlJob[]>(
      'SELECT * FROM public.kleva_website_crawl_job_read($1)',
      [runId],
    );
    if (!rows.length) throw new PermanentJobFailure('AUTHORIZATION_REVOKED');
  }
}

function pathMatches(pathname: string, scope: string): boolean {
  const normalized = scope.endsWith('/') ? scope.slice(0, -1) : scope;
  return (
    normalized === '' ||
    pathname === normalized ||
    pathname.startsWith(`${normalized}/`)
  );
}

function safeCategory(error: unknown): string {
  const value = error instanceof Error ? error.message : 'PROCESSING_FAILED';
  if (value === 'AUTHORIZATION_REVOKED') return value;
  if (value === 'NO_EXTRACTABLE_TEXT') return value;
  if (value === 'CRAWL_BUDGET_REACHED') return value;
  if (value === 'RESPONSE_TOO_LARGE') return value;
  if (
    value === 'ADDRESS_NOT_PUBLIC' ||
    value.startsWith('REDIRECT_') ||
    value === 'HOST_NOT_ALLOWED'
  )
    return 'DESTINATION_REJECTED';
  if (value === 'ROBOTS_DISALLOWED') return value;
  if (value.includes('TIMEOUT')) return 'REQUEST_TIMEOUT';
  if (value.startsWith('HTTP_STATUS_')) return 'HTTP_FAILURE';
  if (value.includes('ORIGIN_BUSY')) return 'ORIGIN_BUSY';
  return 'PROCESSING_FAILED';
}
