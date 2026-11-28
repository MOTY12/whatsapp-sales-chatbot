import { Injectable } from '@nestjs/common';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import {
  canonicalWebsiteUrl,
  resolvePublicAddresses,
} from './website-url-policy';
import { websiteKnowledgeConfig } from '../../config/env';

export type SafePageResponse = {
  url: URL;
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
};

@Injectable()
export class WebsiteFetchPolicyService {
  private readonly lastRequestByOrigin = new Map<string, number>();

  async fetch(
    rawUrl: string,
    options: {
      maxBytes?: number;
      maxRedirects?: number;
      signal?: AbortSignal;
      contentTypes?: string[];
      allowStatuses?: number[];
      minIntervalMs?: number;
    } = {},
  ): Promise<SafePageResponse> {
    const config = websiteKnowledgeConfig();
    let url = canonicalWebsiteUrl(rawUrl, true);
    const origin = url.origin;
    const visited = new Set<string>([url.href]);
    const maxBytes = options.maxBytes ?? config.maxResponseBytes;
    for (let redirects = 0; ; redirects += 1) {
      if (url.origin !== origin)
        throw new Error('REDIRECT_ORIGIN_NOT_AUTHORIZED');
      const addresses = await resolvePublicAddresses(
        url.hostname.replace(/^\[|\]$/g, ''),
      );
      await this.rateLimit(url.origin, options.signal, options.minIntervalMs);
      const response = await this.requestPinned(
        url,
        addresses,
        maxBytes,
        options.signal,
        options.contentTypes ?? ['text/html', 'application/xhtml+xml'],
        options.allowStatuses ?? [],
      );
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.location;
        if (
          typeof location !== 'string' ||
          redirects >= (options.maxRedirects ?? config.maxRedirects)
        )
          throw new Error('REDIRECT_LIMIT');
        let next: URL;
        try {
          next = canonicalWebsiteUrl(new URL(location, url).href, true);
        } catch {
          throw new Error('REDIRECT_TARGET_NOT_ALLOWED');
        }
        if (next.origin !== origin)
          throw new Error('REDIRECT_ORIGIN_NOT_AUTHORIZED');
        if (visited.has(next.href)) throw new Error('REDIRECT_LOOP');
        visited.add(next.href);
        url = next;
        continue;
      }
      return { ...response, url };
    }
  }

  private async rateLimit(
    origin: string,
    signal?: AbortSignal,
    requestedInterval?: number,
  ) {
    const interval = Math.max(
      websiteKnowledgeConfig().minRequestIntervalMs,
      requestedInterval ?? 0,
    );
    const last = this.lastRequestByOrigin.get(origin) ?? 0;
    const waitMs = Math.max(0, interval - (Date.now() - last));
    if (waitMs)
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error('REQUEST_TIMEOUT'));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, waitMs);
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
      });
    this.lastRequestByOrigin.set(origin, Date.now());
    if (this.lastRequestByOrigin.size > 2000)
      this.lastRequestByOrigin.delete(
        this.lastRequestByOrigin.keys().next().value as string,
      );
  }

  private requestPinned(
    url: URL,
    addresses: Awaited<ReturnType<typeof resolvePublicAddresses>>,
    maxBytes: number,
    signal: AbortSignal | undefined,
    contentTypes: string[],
    allowStatuses: number[],
  ): Promise<Omit<SafePageResponse, 'url'>> {
    const address = addresses[0];
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (category: string) => {
        if (!settled) {
          settled = true;
          reject(new Error(category));
        }
      };
      const req = httpsRequest(
        {
          protocol: 'https:',
          hostname: url.hostname.replace(/^\[|\]$/g, ''),
          port: 443,
          method: 'GET',
          path: `${url.pathname}${url.search}`,
          agent: false,
          timeout: websiteKnowledgeConfig().requestTimeoutMs,
          signal,
          servername: isIP(url.hostname.replace(/^\[|\]$/g, ''))
            ? undefined
            : url.hostname,
          rejectUnauthorized: true,
          lookup: (_hostname, _options, callback) =>
            callback(null, address.address, address.family),
          headers: {
            accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
            'accept-encoding': 'identity',
            'user-agent': 'KlevaCrawler/1.0 (+https://kleva.ai/crawler)',
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          const headers = res.headers;
          if ([301, 302, 303, 307, 308].includes(status)) {
            res.resume();
            settled = true;
            resolve({ status, headers, body: Buffer.alloc(0) });
            return;
          }
          if (allowStatuses.includes(status)) {
            res.resume();
            settled = true;
            resolve({ status, headers, body: Buffer.alloc(0) });
            return;
          }
          if (status < 200 || status >= 300) {
            res.resume();
            fail(`HTTP_STATUS_${status}`);
            return;
          }
          const type = String(headers['content-type'] ?? '')
            .split(';', 1)[0]
            .trim()
            .toLowerCase();
          if (!contentTypes.includes(type)) {
            res.resume();
            fail('CONTENT_TYPE_NOT_ALLOWED');
            return;
          }
          const encoding = String(
            headers['content-encoding'] ?? 'identity',
          ).toLowerCase();
          if (encoding !== 'identity') {
            res.resume();
            fail('CONTENT_ENCODING_NOT_ALLOWED');
            return;
          }
          const length = Number(headers['content-length']);
          if (Number.isFinite(length) && length > maxBytes) {
            res.resume();
            fail('RESPONSE_TOO_LARGE');
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer | string) => {
            const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += value.length;
            if (size > maxBytes) {
              res.destroy();
              fail('RESPONSE_TOO_LARGE');
              return;
            }
            chunks.push(value);
          });
          res.on('end', () => {
            if (!settled) {
              settled = true;
              resolve({ status, headers, body: Buffer.concat(chunks) });
            }
          });
          res.on('error', () => fail('NETWORK_FAILURE'));
        },
      );
      req.on('timeout', () => req.destroy(new Error('REQUEST_TIMEOUT')));
      req.on('error', (error: NodeJS.ErrnoException) =>
        fail(
          error.message === 'REQUEST_TIMEOUT'
            ? 'REQUEST_TIMEOUT'
            : 'NETWORK_FAILURE',
        ),
      );
      req.end();
    });
  }
}
