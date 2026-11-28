import { createHash, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { seedTenant } from './fixtures';
import { applyMigrations, createIntegrationDatabase } from './postgres';

describe('authorized website knowledge ingestion', () => {
  let database: Awaited<ReturnType<typeof createIntegrationDatabase>>;
  let admin: DataSource;
  let runtime: DataSource;
  let merchant: DataSource;
  let credentials: Awaited<ReturnType<typeof database.merchantCredentials>>;
  let businessA: string;
  let businessB: string;
  let accountA: string;
  let digestA: string;
  let sourceId: string;
  const challenge = 'website-ownership-challenge-' + 'x'.repeat(32);

  beforeAll(async () => {
    database = await createIntegrationDatabase();
    admin = await database.migrator();
    await applyMigrations(admin);
    const first = await seedTenant(admin, 1);
    const second = await seedTenant(admin, 2);
    businessA = first.business.id;
    businessB = second.business.id;
    credentials = await database.merchantCredentials(admin);
    await database.grantRuntimeAccess(admin);
    runtime = await database.runtime();
    merchant = new DataSource({
      type: 'postgres',
      host: credentials.host,
      port: Number(credentials.port),
      username: credentials.username,
      password: credentials.password,
      database: credentials.database,
      synchronize: false,
    });
    await merchant.initialize();
    const [account] = await admin.query<{ id: string }[]>(
      `INSERT INTO public.accounts(issuer,subject) VALUES ('https://website.test','merchant-owner') RETURNING id`,
    );
    accountA = account.id;
    await admin.query(
      `INSERT INTO public.business_members("businessId","accountId",role,status) VALUES ($1,$2,'owner','active')`,
      [businessA, accountA],
    );
    await admin.query(
      `INSERT INTO public.business_members("businessId","accountId",role,status) VALUES ($1,$2,'owner','active')`,
      [businessB, accountA],
    );
    digestA = createHash('sha256')
      .update('website-owner-session-token')
      .digest('hex');
    await admin.query(
      `INSERT INTO public.merchant_sessions(token_digest,csrf_digest,account_id) VALUES ($1,'csrf',$2)`,
      [digestA, accountA],
    );
    sourceId = randomUUID();
  });

  afterAll(async () => {
    await merchant?.destroy();
    await runtime?.destroy();
    await database?.close();
  });

  async function asMerchant<T>(
    businessId: string,
    operation: (manager: import('typeorm').EntityManager) => Promise<T>,
  ) {
    return merchant.transaction(async (manager) => {
      await manager.query(
        "SELECT set_config('kleva.business_id',$1,true),set_config('kleva.session_digest',$2,true)",
        [businessId, digestA],
      );
      return operation(manager);
    });
  }

  it('verifies ownership via runtime-only proof, keeps tenant data isolated, and publishes immutable page revisions', async () => {
    const challengeDigest = createHash('sha256')
      .update(challenge)
      .digest('hex');
    const [created] = await asMerchant(businessA, (manager) =>
      manager.query<{ id: string }[]>(
        'SELECT * FROM public.kleva_website_source_create($1,$2,$3,$4,$5)',
        [
          sourceId,
          'Main shop',
          'https://shop.example.test',
          'DNS_TXT',
          challengeDigest,
        ],
      ),
    );
    expect(created.id).toBe(sourceId);

    const [sourceInfo] = await asMerchant(businessA, (manager) =>
      manager.query<{ challenge_digest: string }[]>(
        'SELECT * FROM public.kleva_website_source_verification_info($1)',
        [sourceId],
      ),
    );
    expect(sourceInfo.challenge_digest).toBe(challengeDigest);
    await expect(
      asMerchant(businessB, (manager) =>
        manager.query(
          'SELECT * FROM public.kleva_website_source_verification_info($1)',
          [sourceId],
        ),
      ),
    ).resolves.toEqual([]);

    await runtime.transaction(async (manager) => {
      await manager.query(
        "SELECT set_config('kleva.business_id',$1,true),set_config('kleva.session_digest',$2,true)",
        [businessA, digestA],
      );
      await manager.query(
        'SELECT * FROM public.kleva_website_source_verify($1,$2,$3)',
        [sourceId, true, challengeDigest],
      );
    });
    const verificationAudit = await admin.query<{ action: string }[]>(
      'SELECT action FROM public.website_knowledge_audit_events WHERE business_id=$1 AND source_id=$2 ORDER BY created_at',
      [businessA, sourceId],
    );
    expect(verificationAudit.map((event) => event.action)).toContain(
      'OWNERSHIP_VERIFIED',
    );
    await asMerchant(businessA, async (manager) => {
      const rows = await manager.query<Array<{ status: string }>>(
        'SELECT * FROM public.kleva_website_source_authorize($1,$2::jsonb,$3::jsonb,$4)',
        [
          sourceId,
          '[]',
          '["/login","/checkout"]',
          'WEBSITE_CONTENT_AUTHORIZATION_V1',
        ],
      );
      expect(rows[0].status).toBe('AUTHORIZED');
      expect(
        await manager.query('SELECT * FROM public.kleva_website_source_list()'),
      ).toHaveLength(1);
    });
    const authorizationAudit = await admin.query<{ action: string }[]>(
      'SELECT action FROM public.website_knowledge_audit_events WHERE business_id=$1 AND source_id=$2 ORDER BY created_at',
      [businessA, sourceId],
    );
    expect(authorizationAudit.map((event) => event.action)).toContain(
      'CONTENT_AUTHORIZED',
    );

    const discoveryKey = randomUUID();
    const [discovery] = await asMerchant(businessA, (manager) =>
      manager.query<{ id: string; status: string }[]>(
        'SELECT * FROM public.kleva_website_crawl_start($1,$2,$3::jsonb,$4,$5,$6)',
        [
          discoveryKey,
          sourceId,
          JSON.stringify(['https://shop.example.test/about']),
          false,
          'DISCOVER',
          24,
        ],
      ),
    );
    const [discoveryRetry] = await asMerchant(businessA, (manager) =>
      manager.query<{ id: string }[]>(
        'SELECT * FROM public.kleva_website_crawl_start($1,$2,$3::jsonb,$4,$5,$6)',
        [
          discoveryKey,
          sourceId,
          JSON.stringify(['https://shop.example.test/about']),
          false,
          'DISCOVER',
          24,
        ],
      ),
    );
    expect(discoveryRetry.id).toBe(discovery.id);
    const [discoveryJob] = await runtime.query<{ run_id: string }[]>(
      'SELECT * FROM public.kleva_website_crawl_job_read($1)',
      [discovery.id],
    );
    const [page] = await runtime.query<
      { page_id: string; selected: boolean }[]
    >('SELECT * FROM public.kleva_website_page_discover($1,$2,$3)', [
      discoveryJob.run_id,
      'https://shop.example.test/about',
      0,
    ]);
    expect(page.selected).toBe(false);
    const [discoveredDocument] = await runtime.query<
      { status: string; draft_revision_id: string | null }[]
    >(
      'SELECT status,draft_revision_id FROM public.knowledge_documents WHERE id=(SELECT document_id FROM public.website_knowledge_pages WHERE id=$1)',
      [page.page_id],
    );
    expect(discoveredDocument).toMatchObject({
      status: 'PROCESSING',
      draft_revision_id: null,
    });
    await runtime.query('SELECT public.kleva_website_crawl_finish($1,NULL)', [
      discovery.id,
    ]);
    await expect(
      asMerchant(businessA, (manager) =>
        manager.query(
          'SELECT * FROM public.kleva_website_crawl_start($1,$2,$3::jsonb,$4,$5,$6)',
          [
            randomUUID(),
            sourceId,
            JSON.stringify(['https://shop.example.test/about']),
            false,
            'CRAWL',
            24,
          ],
        ),
      ),
    ).rejects.toMatchObject({ driverError: { code: '22023' } });
    await asMerchant(businessA, (manager) =>
      manager.query('SELECT public.kleva_website_page_select($1,$2,true)', [
        sourceId,
        page.page_id,
      ]),
    );

    const requestKey = randomUUID();
    const [run] = await asMerchant(businessA, (manager) =>
      manager.query<{ id: string; status: string }[]>(
        'SELECT * FROM public.kleva_website_crawl_start($1,$2,$3::jsonb,$4,$5,$6)',
        [
          requestKey,
          sourceId,
          JSON.stringify(['https://shop.example.test/about']),
          false,
          'CRAWL',
          24,
        ],
      ),
    );
    const [retry] = await asMerchant(businessA, (manager) =>
      manager.query<{ id: string }[]>(
        'SELECT * FROM public.kleva_website_crawl_start($1,$2,$3::jsonb,$4,$5,$6)',
        [
          requestKey,
          sourceId,
          JSON.stringify(['https://shop.example.test/about']),
          false,
          'CRAWL',
          24,
        ],
      ),
    );
    expect(retry.id).toBe(run.id);
    await expect(
      asMerchant(businessA, (manager) =>
        manager.query(
          'SELECT * FROM public.kleva_website_crawl_start($1,$2,$3::jsonb,$4,$5,$6)',
          [
            requestKey,
            sourceId,
            JSON.stringify(['https://shop.example.test/contact']),
            false,
            'CRAWL',
            24,
          ],
        ),
      ),
    ).rejects.toMatchObject({ driverError: { code: '22023' } });

    const [job] = await runtime.query<{ run_id: string }[]>(
      'SELECT * FROM public.kleva_website_crawl_job_read($1)',
      [run.id],
    );
    const [crawlPage] = await runtime.query<{ page_id: string }[]>(
      'SELECT * FROM public.kleva_website_page_discover($1,$2,$3)',
      [job.run_id, 'https://shop.example.test/about', 0],
    );
    const content =
      'Our shop delivers handmade skincare products throughout Lagos and Abuja.';
    const checksum = createHash('sha256')
      .update('About\n' + content)
      .digest('hex');
    await runtime.query(
      'SELECT public.kleva_website_page_save($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [
        run.id,
        crawlPage.page_id,
        'About',
        content,
        checksum,
        200,
        'etag-v1',
        'Wed, 01 Jan 2026 00:00:00 GMT',
        420,
        'website-text-v1',
      ],
    );

    const [draft] = await asMerchant(businessA, (manager) =>
      manager.query<
        { id: string; document_id: string; review_status: string }[]
      >(
        'SELECT id,document_id,review_status FROM public.kleva_website_page_list($1)',
        [sourceId],
      ),
    );
    expect(draft.review_status).toBe('PENDING_REVIEW');
    await asMerchant(businessA, async (manager) => {
      await manager.query(
        'SELECT * FROM public.kleva_website_page_publish($1,$2)',
        [sourceId, draft.id],
      );
    });
    const publishAudit = await admin.query<{ action: string }[]>(
      'SELECT action FROM public.website_knowledge_audit_events WHERE business_id=$1 AND source_id=$2 ORDER BY created_at',
      [businessA, sourceId],
    );
    expect(publishAudit.map((event) => event.action)).toContain(
      'PAGE_PUBLISHED',
    );
    const [published] = await runtime.query<
      { status: string; published_revision_id: string | null }[]
    >(
      `SELECT status,published_revision_id FROM public.knowledge_documents WHERE business_id=$1 AND id=$2`,
      [businessA, draft.document_id],
    );
    expect(published).toMatchObject({
      status: 'PUBLISHED',
      published_revision_id: expect.any(String),
    });
    const search = await runtime.query<Array<{ content: string }>>(
      'SELECT content FROM public.kleva_search_published_documents($1,$2,$3)',
      [businessA, 'skincare Lagos Abuja', 5],
    );
    expect(
      search.some(({ content: text }) => text.includes('handmade skincare')),
    ).toBe(true);

    await asMerchant(businessA, (manager) =>
      manager.query('SELECT public.kleva_website_page_select($1,$2,false)', [
        sourceId,
        draft.id,
      ]),
    );
    const [excludedDocument] = await runtime.query<
      { published_revision_id: string | null }[]
    >(
      'SELECT published_revision_id FROM public.knowledge_documents WHERE business_id=$1 AND id=$2',
      [businessA, draft.document_id],
    );
    expect(excludedDocument.published_revision_id).toBeNull();

    await asMerchant(businessA, async (manager) => {
      await manager.query('SELECT public.kleva_website_source_revoke($1)', [
        sourceId,
      ]);
    });
    const [revokedDocument] = await runtime.query<
      { published_revision_id: string | null }[]
    >(
      `SELECT published_revision_id FROM public.knowledge_documents WHERE business_id=$1 AND id=$2`,
      [businessA, draft.document_id],
    );
    expect(revokedDocument.published_revision_id).toBeNull();
    const [count] = await admin.query<{ revisions: number }[]>(
      `SELECT count(*)::integer AS revisions FROM public.website_knowledge_revisions WHERE business_id=$1 AND page_id=$2`,
      [businessA, draft.id],
    );
    expect(count.revisions).toBe(1);
    const reactivationChallenge = `website-reactivation-${'r'.repeat(32)}`;
    const reactivationDigest = createHash('sha256')
      .update(reactivationChallenge)
      .digest('hex');
    await asMerchant(businessA, (manager) =>
      manager.query(
        'SELECT * FROM public.kleva_website_source_challenge_rotate($1,$2)',
        [sourceId, reactivationDigest],
      ),
    );
    const [reactivatedSource] = await asMerchant(businessA, (manager) =>
      manager.query<{ status: string }[]>(
        'SELECT status FROM public.kleva_website_source_list() WHERE id=$1',
        [sourceId],
      ),
    );
    expect(reactivatedSource.status).toBe('PENDING_VERIFICATION');
    const revocationAudit = await admin.query<{ action: string }[]>(
      'SELECT action FROM public.website_knowledge_audit_events WHERE business_id=$1 AND source_id=$2 ORDER BY created_at',
      [businessA, sourceId],
    );
    expect(revocationAudit.map((event) => event.action)).toContain(
      'AUTHORIZATION_REVOKED',
    );
    expect(revocationAudit.map((event) => event.action)).toContain(
      'CHALLENGE_ROTATED',
    );
  });

  it('denies direct merchant table reads and exposes no foreign tenant source', async () => {
    await expect(
      asMerchant(businessA, (manager) =>
        manager.query('SELECT * FROM public.website_knowledge_sources'),
      ),
    ).rejects.toMatchObject({ driverError: { code: '42501' } });
    await expect(
      asMerchant(businessB, (manager) =>
        manager.query('SELECT * FROM public.kleva_website_source_list()'),
      ),
    ).resolves.toEqual([]);
  });
});
