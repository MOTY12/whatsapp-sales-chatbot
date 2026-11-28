# Website knowledge crawling

KNOWLEDGE-005 adds an opt-in website source workflow to the shared knowledge
pipeline. It is disabled by default. Imported pages are drafts and never enter
retrieval until a merchant explicitly publishes them through the existing
knowledge document lifecycle.

## Merchant flow

1. Register an HTTPS website origin and choose DNS TXT or verification-file
   proof. The random challenge expires after 24 hours; only its SHA-256 digest
   is stored in PostgreSQL. A challenge can be renewed while verification is
   pending. A revoked source must be verified and authorized again before reuse.
2. Verify control of that exact origin. Subdomains and redirect destinations
   require their own source and verification.
3. Explicitly confirm the right to process the website content and set optional
   include/exclude path scopes.
4. Discover pages from merchant-provided starting URLs, robots.txt sitemap
   declarations, bounded sitemap indexes, and same-origin links. Discovery
   creates only selectable page records.
5. Select pages and queue an import/refresh. The worker creates immutable draft
   revisions. Merchants review and publish each page; the existing knowledge
   indexing endpoint can then build its semantic index.
6. Revoke the source to stop future work and remove its published revisions
   from shared retrieval. Revision history remains available for audit.

## Fetch and crawl policy

Set `WEBSITE_KNOWLEDGE_ENABLED=true` only after applying the migration and
runtime grants. All limits are bounded in `src/config/env.ts` and documented in
`.env.example`. Initial defaults include HTTPS only, 50 fetched pages, depth 3,
5 redirects, 10 second request timeout, 2 MiB per response, 20 MiB per run,
500,000 extracted characters, 5 minute crawl duration, one request per origin
per second, one concurrent run per origin, five global runs, 24 hour refresh
minimum, and a maximum of three queued/running operations per business.

Every request and redirect resolves all A/AAAA records, rejects any non-public
answer, and pins the HTTPS request to a validated address while retaining TLS
hostname validation. Redirects must remain on the exact verified origin.
Compressed responses, non-HTML pages, unsupported ports and unsupported
protocols are rejected. JavaScript is never executed. DNS TXT is supported for
ownership proof; verification-file requests use the same pinned HTTPS policy.

Kleva identifies requests with `KlevaCrawler/1.0`. A missing robots.txt (404)
permits crawling; other fetch errors fail closed and can be retried. Applicable
disallow rules are respected, sitemap declarations are fetched only when they
remain on the verified origin, and crawl-delay increases the request interval.
Robots directives are not overridden by merchant authorization.

The crawler extracts bounded visible text using parse5 and deterministic
exclusion rules. It does not render imported HTML in the dashboard, execute
scripts, submit forms, crawl authenticated pages, or modify business profiles,
catalog prices, inventory, or payment instructions. Sites that require
client-side rendering are unsupported in this milestone.

## Operations and verification

- Apply migrations with the deployment migration operator, then run the
  restricted-role grant workflow so merchant and runtime roles receive only
  the website function grants they need.
- Run the API and BullMQ worker separately using the existing process model.
- Monitor safe `knowledge.website.crawl_failed` classifications and the
  website run status; request IDs, URLs, page contents, challenges, and
  credentials are not included in worker logs.
- Use the disposable PostgreSQL/Redis integration suite before release. Also
  verify DNS/file proof, robots behavior, and redirects against a controlled
  public staging website. Do not test against private infrastructure.

The extractor is bounded plain-text extraction rather than a structured data
catalog importer. Structured schema.org data, JavaScript rendering, scheduled
refresh automation, and operator-managed network egress controls remain future
work. Deployment network policy should independently block private and
metadata-service egress.
