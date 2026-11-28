'use client';

import { useCallback, useEffect, useState } from 'react';
import type { WebsiteKnowledgePage, WebsiteKnowledgeSource } from '@/lib/api';
import styles from './website-knowledge.module.css';

type Props = { businessId: string };
type Verification = {
  type: string;
  name?: string;
  url?: string;
  value: string;
};

function csrfHeaders() {
  const headers = new Headers({ Accept: 'application/json' });
  const cookie = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('kleva_csrf='));
  if (cookie)
    headers.set(
      'X-CSRF-Token',
      decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1)),
    );
  return headers;
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = csrfHeaders();
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
  const response = await fetch(path, { ...init, headers, cache: 'no-store' });
  if (response.status === 401) {
    window.dispatchEvent(new Event('kleva-session-expired'));
    throw new Error('Your session expired. Sign in again.');
  }
  const body = (await response.json().catch(() => null)) as {
    error?: { message?: string };
  } | null;
  if (!response.ok)
    throw new Error(
      body?.error?.message ??
        'Website knowledge request could not be completed.',
    );
  return body as T;
}

export function WebsiteKnowledge({ businessId }: Props) {
  const [sources, setSources] = useState<WebsiteKnowledgeSource[]>([]);
  const [pages, setPages] = useState<WebsiteKnowledgePage[]>([]);
  const [activeId, setActiveId] = useState('');
  const [verification, setVerification] = useState<Verification | null>(null);
  const [challenge, setChallenge] = useState('');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [method, setMethod] = useState<'DNS_TXT' | 'FILE'>('DNS_TXT');
  const [urls, setUrls] = useState('');
  const [permission, setPermission] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const base = `/api/knowledge/${businessId}/website/sources`;

  const refresh = useCallback(async () => {
    const result = await apiJson<WebsiteKnowledgeSource[]>(base);
    setSources(result);
    if (!activeId && result[0]) setActiveId(result[0].id);
    return result;
  }, [activeId, base]);

  const refreshPages = useCallback(async () => {
    if (!activeId) {
      setPages([]);
      return;
    }
    setPages(
      await apiJson<WebsiteKnowledgePage[]>(`${base}/${activeId}/pages`),
    );
  }, [activeId, base]);

  useEffect(() => {
    let live = true;
    const poll = async () => {
      try {
        const rows = await apiJson<WebsiteKnowledgeSource[]>(base);
        if (live) setSources(rows);
        if (activeId) {
          const items = await apiJson<WebsiteKnowledgePage[]>(
            `${base}/${activeId}/pages`,
          );
          if (live) setPages(items);
        }
      } catch (reason) {
        if (live)
          setError(
            reason instanceof Error
              ? reason.message
              : 'Could not refresh website status.',
          );
      }
    };
    void poll();
    const timer = window.setInterval(() => {
      if (activeId) void poll();
    }, 6000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [activeId, base]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'The website operation failed.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function addSource(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      const result = await apiJson<
        WebsiteKnowledgeSource & { verification: Verification }
      >(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName: name,
          url,
          verificationMethod: method,
        }),
      });
      setActiveId(result.id);
      setVerification(result.verification);
      setChallenge(result.verification.value);
      setName('');
      setUrl('');
      setNotice(
        'Website added. Complete ownership verification before authorizing content ingestion.',
      );
      await refresh();
    });
  }

  async function verify() {
    if (!activeId) return;
    await run(async () => {
      await apiJson(`${base}/${activeId}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challenge }),
      });
      setVerification(null);
      setNotice(
        'Website control verified. Review the processing authorization before enabling ingestion.',
      );
      await refresh();
    });
  }

  async function issueChallenge() {
    if (!activeId) return;
    await run(async () => {
      const result = await apiJson<{ verification: Verification }>(
        `${base}/${activeId}/challenge`,
        { method: 'POST' },
      );
      setVerification(result.verification);
      setChallenge(result.verification.value);
    });
  }

  async function authorize() {
    if (!activeId) return;
    await run(async () => {
      await apiJson(`${base}/${activeId}/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirmPermission: permission,
          includePaths: [],
          excludePaths: [
            '/login',
            '/account',
            '/checkout',
            '/cart',
            '/admin',
            '/search',
            '/password-reset',
          ],
        }),
      });
      setNotice('Website ingestion authorized. You can now discover pages.');
      await refresh();
    });
  }

  async function crawl(mode: 'DISCOVER' | 'CRAWL') {
    if (!activeId) return;
    await run(async () => {
      const pageUrls = urls
        .split(/\r?\n/)
        .map((item) => item.trim())
        .filter(Boolean);
      const selectedUrls =
        mode === 'CRAWL'
          ? pages
              .filter((page) => page.selected)
              .map((page) => page.canonical_url)
          : pageUrls;
      const response = await apiJson<{ id: string }>(
        `${base}/${activeId}/crawl`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({
            urls: selectedUrls,
            discoverSitemap: mode === 'DISCOVER',
            mode,
          }),
        },
      );
      setNotice(
        mode === 'DISCOVER'
          ? `Page discovery queued (${response.id}). Discovered pages are not imported until you select them.`
          : `Selected-page crawl queued (${response.id}). Extracted content remains a draft until you approve each page.`,
      );
      await refreshPages();
    });
  }

  async function selectPage(page: WebsiteKnowledgePage, selected: boolean) {
    await run(async () => {
      await apiJson(`${base}/${activeId}/pages/${page.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selected }),
      });
      await refreshPages();
    });
  }

  async function publishPage(page: WebsiteKnowledgePage) {
    await run(async () => {
      await apiJson(`${base}/${activeId}/pages/${page.id}/publish`, {
        method: 'POST',
      });
      setNotice(
        'Approved page published to the shared WhatsApp and website chat knowledge base.',
      );
      await refreshPages();
      await refresh();
    });
  }

  async function indexPage(page: WebsiteKnowledgePage) {
    await run(async () => {
      await apiJson(
        `/api/knowledge/${businessId}/documents/${page.document_id}/reindex`,
        { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() } },
      );
      setNotice(
        'Semantic indexing queued. The page is already available through keyword search while indexing runs.',
      );
    });
  }

  async function revoke() {
    if (
      !activeId ||
      !window.confirm(
        'Revoke website authorization and remove all its pages from customer retrieval?',
      )
    )
      return;
    await run(async () => {
      await apiJson(`${base}/${activeId}/revoke`, { method: 'POST' });
      setNotice(
        'Website authorization revoked; published website content is no longer available to retrieval.',
      );
      await refresh();
      await refreshPages();
    });
  }

  const active = sources.find((source) => source.id === activeId);
  return (
    <section
      className={styles.section}
      aria-labelledby="website-knowledge-heading"
    >
      <div className={styles.heading}>
        <div>
          <div className="eyebrow">AUTHORIZED WEBSITE CONTENT</div>
          <h2 id="website-knowledge-heading">Import from your website</h2>
          <p className="muted">
            Verify control, authorize processing, review extracted pages, then
            publish approved content.
          </p>
        </div>
      </div>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
      <form className={styles.form} onSubmit={addSource}>
        <label>
          Website name
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={120}
            placeholder="Main business website"
          />
        </label>
        <label>
          HTTPS website origin
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            required
            type="url"
            placeholder="https://example.com"
          />
        </label>
        <label>
          Verification method
          <select
            value={method}
            onChange={(event) =>
              setMethod(event.target.value as 'DNS_TXT' | 'FILE')
            }
          >
            <option value="DNS_TXT">DNS TXT record</option>
            <option value="FILE">Verification file</option>
          </select>
        </label>
        <button disabled={busy} type="submit">
          {busy ? 'Adding…' : 'Add website'}
        </button>
      </form>
      {!!sources.length && (
        <label className={styles.sourcePicker}>
          Website source
          <select
            value={activeId}
            onChange={(event) => setActiveId(event.target.value)}
          >
            {sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.display_name} · {source.status}
              </option>
            ))}
          </select>
        </label>
      )}
      {(active?.status === 'PENDING_VERIFICATION' ||
        active?.status === 'REVOKED') &&
        !verification && (
          <div className={styles.card}>
            <h3>
              {active.status === 'REVOKED'
                ? 'Website authorization revoked'
                : 'Website ownership verification pending'}
            </h3>
            <p>
              {active.status === 'REVOKED'
                ? 'To use this source again, verify website control and authorize content processing again.'
                : 'The verification challenge is only shown once. Generate a fresh challenge if you did not save it or it expired.'}
            </p>
            <button
              disabled={busy}
              onClick={() => void issueChallenge()}
              type="button"
            >
              Generate verification challenge
            </button>
          </div>
        )}
      {verification && active && (
        <div className={styles.card}>
          <h3>Verify {active.display_name}</h3>
          <p>
            Place this exact challenge on the website. It expires after 24 hours
            and can be used once.
          </p>
          {verification.type === 'TXT' ? (
            <dl>
              <dt>DNS record</dt>
              <dd>TXT</dd>
              <dt>Name</dt>
              <dd>
                <code>{verification.name}</code>
              </dd>
              <dt>Value</dt>
              <dd>
                <code>{verification.value}</code>
              </dd>
            </dl>
          ) : (
            <dl>
              <dt>File URL</dt>
              <dd>
                <code>{verification.url}</code>
              </dd>
              <dt>File contents</dt>
              <dd>
                <code>{verification.value}</code>
              </dd>
            </dl>
          )}
          <label>
            Challenge value
            <input
              value={challenge}
              onChange={(event) => setChallenge(event.target.value)}
              autoComplete="off"
            />
          </label>
          <button disabled={busy} onClick={() => void verify()} type="button">
            Verify website control
          </button>
        </div>
      )}
      {active?.status === 'VERIFIED' && (
        <div className={styles.card}>
          <h3>Authorize website processing</h3>
          <p>
            Ownership verification does not grant content-processing permission.
            Confirm that your business is authorized to let Kleva process these
            public pages for its AI assistant.
          </p>
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              checked={permission}
              onChange={(event) => setPermission(event.target.checked)}
            />
            I have permission to authorize processing and use of content from
            this website.
          </label>
          <button
            disabled={busy || !permission}
            onClick={() => void authorize()}
            type="button"
          >
            Authorize content ingestion
          </button>
        </div>
      )}
      {active?.status === 'AUTHORIZED' && (
        <div className={styles.card}>
          <h3>Discover and review pages</h3>
          <p>
            Discovery uses public HTTPS pages only, respects robots.txt, and
            never publishes content automatically.
          </p>
          <label>
            Starting page URLs, one per line
            <textarea
              value={urls}
              onChange={(event) => setUrls(event.target.value)}
              rows={3}
              placeholder={`${active.origin}/\n${active.origin}/products`}
            />
          </label>
          <button
            disabled={busy}
            onClick={() => void crawl('DISCOVER')}
            type="button"
          >
            Discover pages
          </button>
          <div className={styles.pageList}>
            <h4>Found pages ({pages.length})</h4>
            {pages.map((page) => (
              <article key={page.id} className={styles.page}>
                <label className={styles.checkbox}>
                  <input
                    type="checkbox"
                    checked={page.selected}
                    onChange={(event) =>
                      void selectPage(page, event.target.checked)
                    }
                  />
                  {page.canonical_url}
                </label>
                <div>
                  <strong>{page.title || page.status}</strong>
                  <p>
                    {page.content_preview || 'Waiting for page extraction.'}
                  </p>
                  <small>
                    {page.document_status === 'PUBLISHED' &&
                    page.review_status === 'PENDING_REVIEW'
                      ? 'New draft available; the existing published page remains active.'
                      : page.document_status}
                  </small>
                </div>
                {page.selected && page.review_status === 'PENDING_REVIEW' && (
                  <button
                    disabled={busy}
                    onClick={() => void publishPage(page)}
                    type="button"
                  >
                    Review and publish
                  </button>
                )}
                {page.document_status === 'PUBLISHED' &&
                  page.review_status !== 'PENDING_REVIEW' && (
                    <div className={styles.pageActions}>
                      <span>Published</span>
                      <button
                        disabled={busy}
                        onClick={() => void indexPage(page)}
                        type="button"
                      >
                        Build semantic index
                      </button>
                    </div>
                  )}
              </article>
            ))}
            {pages.some((page) => page.selected) && (
              <button
                disabled={busy}
                onClick={() => void crawl('CRAWL')}
                type="button"
              >
                {pages.some((page) => page.selected && !page.review_status)
                  ? 'Import selected pages'
                  : 'Refresh selected pages'}
              </button>
            )}
          </div>
          <button
            className={styles.danger}
            disabled={busy}
            onClick={() => void revoke()}
            type="button"
          >
            Revoke website authorization
          </button>
        </div>
      )}
    </section>
  );
}
