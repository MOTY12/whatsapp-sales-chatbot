import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { PlatformAdminService } from '../../src/Auth/platform-admin.service';
import { MerchantOidcClient } from '../../src/Auth/oidc-client';
import { createIntegrationDatabase } from './postgres';
import { clientId, clientSecret, startIdentityProvider } from './oidc-fixture';

const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');

describe('platform package administration database bridge', () => {
  let fixture: Awaited<ReturnType<typeof createIntegrationDatabase>>;
  let migrator: DataSource;
  let runtime: DataSource;
  let packageOperatorId: string;
  let packageSession: string;
  let packageCsrf: string;
  let platformService: PlatformAdminService;
  let oidcProvider: Awaited<ReturnType<typeof startIdentityProvider>>;
  const originalEnvironment = new Map<string, string | undefined>();

  beforeAll(async () => {
    fixture = await createIntegrationDatabase();
    migrator = await fixture.migrator();
    await migrator.runMigrations();
    runtime = await fixture.runtime();
    oidcProvider = await startIdentityProvider();
    const configured = {
      OIDC_ISSUER: oidcProvider.issuer,
      OIDC_CLIENT_ID: clientId,
      OIDC_CLIENT_SECRET: clientSecret,
      OIDC_REDIRECT_URI: 'http://localhost:3004/platform/admin/auth/callback',
      PLATFORM_ADMIN_PUBLIC_ORIGIN: 'http://localhost:3004',
      PLATFORM_ADMIN_REDIRECT_URI:
        'http://localhost:3004/platform/admin/auth/callback',
      PLATFORM_ADMIN_ALLOWED_ORIGINS: '',
      PLATFORM_ADMIN_PACKAGE_WRITES_ENABLED: 'true',
      PLATFORM_ADMIN_PACKAGE_RECENT_AUTH_ENABLED: 'true',
      PLATFORM_ADMIN_PACKAGE_APPROVAL_ENABLED: 'true',
      NODE_ENV: 'test',
    };
    for (const [key, value] of Object.entries(configured)) {
      originalEnvironment.set(key, process.env[key]);
      process.env[key] = value;
    }
    platformService = new PlatformAdminService(
      runtime,
      new MerchantOidcClient({
        issuer: new URL(oidcProvider.issuer),
        clientId,
        clientSecret,
        redirect: new URL(configured.OIDC_REDIRECT_URI),
      } as never),
    );
    const [row] = await migrator.query<Array<{ id: string }>>(
      'SELECT public.kleva_platform_operator_provision($1,$2,$3,$4,$5) AS id',
      [
        oidcProvider.issuer,
        'package-admin',
        'packages@example.test',
        'Package Admin',
        'PLATFORM_ADMIN',
      ],
    );
    packageOperatorId = row.id;
    await migrator.query(
      'SELECT public.kleva_platform_operator_permissions_set($1,$2::text[])',
      [
        packageOperatorId,
        [
          'platform.overview.read',
          'platform.package.read',
          'platform.package.create',
          'platform.package.version.create',
          'platform.package.approve',
        ],
      ],
    );
    packageSession = hash(token());
    packageCsrf = hash(token());
    await runtime.query(
      'SELECT public.kleva_platform_admin_session_issue($1,$2,$3,$4,$5,$6)',
      [
        oidcProvider.issuer,
        'package-admin',
        'packages@example.test',
        'Package Admin',
        packageSession,
        packageCsrf,
      ],
    );
  });

  afterAll(async () => {
    await oidcProvider?.close();
    await fixture?.close();
    for (const [key, value] of originalEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  async function mutate(
    action: string,
    id: string,
    payload: Record<string, unknown>,
    proof?: string,
  ) {
    const canonical = JSON.stringify(payload);
    const [result] = await runtime.query<
      Array<{ result: Record<string, unknown> }>
    >(
      'SELECT public.kleva_platform_admin_package_mutate($1,$2,$3::uuid,$4,$5::jsonb,$6) AS result',
      [packageSession, action, id, hash(canonical), canonical, proof ?? null],
    );
    return result.result;
  }

  const terms = (name: string) => ({
    name,
    description: 'Website pilot terms',
    price: '12000.00',
    billingPeriod: 'PILOT',
    pilotDays: 30,
    channels: ['WEBSITE'],
    allowances: {
      aiInputTokens: 1000,
      aiOutputTokens: 800,
      embeddingTokens: 200,
      whatsappOutbound: 0,
    },
    perRequestAiTokens: 300,
    supportCoverage: { description: 'Business hours email support' },
  });

  it('keeps reads and mutations behind action permissions and denies direct table access', async () => {
    const [support] = await migrator.query<Array<{ id: string }>>(
      'SELECT public.kleva_platform_operator_provision($1,$2,$3,$4,$5) AS id',
      [
        'https://accounts.google.com/',
        'no-package-permissions',
        'support@example.test',
        'Support',
        'SUPPORT_OPERATOR',
      ],
    );
    const supportSession = hash(token());
    await runtime.query(
      'SELECT public.kleva_platform_admin_session_issue($1,$2,$3,$4,$5,$6)',
      [
        'https://accounts.google.com/',
        'no-package-permissions',
        'support@example.test',
        'Support',
        supportSession,
        hash(token()),
      ],
    );
    await expect(
      runtime.query(
        "SELECT public.kleva_platform_admin_packages($1,NULL,'ALL','ALL',1,25)",
        [supportSession],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query(
        'SELECT public.kleva_platform_admin_package_mutate($1,$2,$3,$4,$5::jsonb,NULL)',
        [supportSession, 'PACKAGE_CREATE', randomUUID(), hash('{}'), '{}'],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query('SELECT * FROM public.platform_admin_action_receipts'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query(
        'SELECT * FROM public.platform_admin_package_reauth_attempts',
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query('SELECT * FROM public.platform_admin_package_auth_proofs'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query(
        'SELECT public.kleva_commercial_create_package_as_actor($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::jsonb)',
        [
          'spoof',
          'x',
          'x',
          '',
          '1.00',
          'PILOT',
          30,
          ['WEBSITE'],
          '{}',
          1,
          '{}',
        ],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      migrator.query(
        'SELECT public.kleva_platform_operator_permissions_set($1,$2::text[])',
        [support.id, ['platform.package.create']],
      ),
    ).resolves.toBeDefined();
  });

  it('creates a package once for concurrent equivalent idempotent requests and rejects payload conflicts', async () => {
    const id = randomUUID();
    const payload = {
      packageKey: 'browser-starter',
      ...terms('Browser Starter'),
    };
    const [first, second] = await Promise.all([
      mutate('PACKAGE_CREATE', id, payload),
      mutate('PACKAGE_CREATE', id, payload),
    ]);
    expect(first).toEqual(second);
    expect(first.version).toBe(1);
    await expect(
      mutate('PACKAGE_CREATE', id, { ...payload, name: 'Conflicting' }),
    ).rejects.toMatchObject({ code: '23505' });
    const [count] = await migrator.query<Array<{ count: number }>>(
      'SELECT count(*)::int AS count FROM public.commercial_pilot_packages WHERE package_key=$1',
      ['browser-starter'],
    );
    expect(count.count).toBe(1);
    const [receipt] = await migrator.query<Array<{ count: number }>>(
      'SELECT count(*)::int AS count FROM public.platform_admin_action_receipts WHERE request_id=$1',
      [id],
    );
    expect(receipt.count).toBe(1);
  });

  it('creates serial package versions and consumes a session, operator, resource and freshness-bound approval proof once', async () => {
    const [created] = await runtime.query<
      Array<{ result: Record<string, string> }>
    >(
      "SELECT public.kleva_platform_admin_package_mutate($1,'PACKAGE_CREATE',$2,$3,$4::jsonb,NULL) AS result",
      [
        packageSession,
        randomUUID(),
        hash(
          JSON.stringify({ packageKey: 'versioned', ...terms('Version One') }),
        ),
        JSON.stringify({ packageKey: 'versioned', ...terms('Version One') }),
      ],
    );
    const packageId = created.result.packageId;
    const versionPayload = { packageId, ...terms('Version Two') };
    const version = await mutate(
      'PACKAGE_VERSION_CREATE',
      randomUUID(),
      versionPayload,
    );
    expect(version.version).toBe(2);
    const [concurrentA, concurrentB] = await Promise.all([
      mutate('PACKAGE_VERSION_CREATE', randomUUID(), {
        packageId,
        ...terms('Concurrent A'),
      }),
      mutate('PACKAGE_VERSION_CREATE', randomUUID(), {
        packageId,
        ...terms('Concurrent B'),
      }),
    ]);
    expect([concurrentA.version, concurrentB.version].sort()).toEqual([3, 4]);
    const latest = await mutate('PACKAGE_VERSION_CREATE', randomUUID(), {
      packageId,
      ...terms('Approval Candidate'),
    });
    const versionId = String(latest.versionId);
    const principal = {
      id: packageOperatorId,
      email: 'packages@example.test',
      displayName: 'Package Admin',
      preset: 'PLATFORM_ADMIN',
      permissions: ['platform.package.approve'],
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      sessionDigest: packageSession,
    };
    const switchedAttempt = await platformService.startPackageApprovalReauth(
      principal,
      packageId,
      versionId,
    );
    const switchedAuthorization = new URL(switchedAttempt.authorizationUrl);
    const switchedCode = oidcProvider.authorize(
      switchedAuthorization,
      'different-operator',
    );
    const switchedCallback = new URL(
      'http://localhost:3004/platform/admin/auth/callback',
    );
    switchedCallback.searchParams.set('code', switchedCode);
    switchedCallback.searchParams.set(
      'state',
      switchedAuthorization.searchParams.get('state')!,
    );
    await expect(
      platformService.finishLogin(
        switchedCallback.search,
        switchedAttempt.binding,
      ),
    ).rejects.toMatchObject({ status: 401 });

    const attempt = await platformService.startPackageApprovalReauth(
      principal,
      packageId,
      versionId,
    );
    const authorization = new URL(attempt.authorizationUrl);
    const code = oidcProvider.authorize(authorization, 'package-admin');
    const callback = new URL(
      'http://localhost:3004/platform/admin/auth/callback',
    );
    callback.searchParams.set('code', code);
    callback.searchParams.set(
      'state',
      authorization.searchParams.get('state')!,
    );
    const fresh = await platformService.finishLogin(
      callback.search,
      attempt.binding,
    );
    expect(fresh.kind).toBe('approval');
    if (fresh.kind !== 'approval')
      throw new Error('Expected recent-auth proof.');
    await expect(
      platformService.finishLogin(callback.search, attempt.binding),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      platformService.approvePackageVersion(
        principal,
        randomUUID(),
        versionId,
        randomUUID(),
        fresh.proof,
      ),
    ).rejects.toMatchObject({ status: 401 });
    const approved = await platformService.approvePackageVersion(
      principal,
      packageId,
      versionId,
      randomUUID(),
      fresh.proof,
    );
    expect(approved.status).toBe('APPROVED');
    await expect(
      runtime.query(
        "UPDATE public.commercial_pilot_package_versions SET name='changed' WHERE id=$1",
        [versionId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const [audit] = await migrator.query<
      Array<{ actor: string; action: string }>
    >(
      "SELECT actor,action FROM public.platform_admin_audit_events WHERE summary->>'versionId'=$1 ORDER BY created_at DESC LIMIT 1",
      [versionId],
    );
    expect(audit.actor).toBe(`platform_operator:${packageOperatorId}`);
    expect(audit.action).toBe('PACKAGE_APPROVE');
    await expect(
      mutate(
        'PACKAGE_APPROVE',
        randomUUID(),
        { packageId, versionId, price: '0' },
        fresh.proof,
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('revokes active sessions when package permissions are changed', async () => {
    await migrator.query(
      'SELECT public.kleva_platform_operator_permissions_set($1,$2::text[])',
      [packageOperatorId, ['platform.overview.read']],
    );
    await expect(
      runtime.query(
        "SELECT public.kleva_platform_admin_packages($1,NULL,'ALL','ALL',1,25)",
        [packageSession],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('rejects expired and revoked platform sessions at the SQL boundary', async () => {
    const [readOnly] = await migrator.query<Array<{ id: string }>>(
      'SELECT public.kleva_platform_operator_provision($1,$2,$3,$4,$5) AS id',
      [
        oidcProvider.issuer,
        'revoked-package-reader',
        'reader@example.test',
        'Reader',
        'SUPPORT_OPERATOR',
      ],
    );
    await migrator.query(
      'SELECT public.kleva_platform_operator_permissions_set($1,$2::text[])',
      [readOnly.id, ['platform.package.read']],
    );
    const expired = hash(token());
    await runtime.query(
      'SELECT public.kleva_platform_admin_session_issue($1,$2,$3,$4,$5,$6)',
      [
        oidcProvider.issuer,
        'revoked-package-reader',
        'reader@example.test',
        'Reader',
        expired,
        hash(token()),
      ],
    );
    await migrator.query(
      "UPDATE public.platform_admin_sessions SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 second' WHERE token_digest=$1",
      [expired],
    );
    await expect(
      runtime.query(
        "SELECT public.kleva_platform_admin_packages($1,NULL,'ALL','ALL',1,25)",
        [expired],
      ),
    ).rejects.toMatchObject({ code: '42501' });

    const revoked = hash(token());
    await runtime.query(
      'SELECT public.kleva_platform_admin_session_issue($1,$2,$3,$4,$5,$6)',
      [
        oidcProvider.issuer,
        'revoked-package-reader',
        'reader@example.test',
        'Reader',
        revoked,
        hash(token()),
      ],
    );
    await migrator.query('SELECT public.kleva_platform_operator_revoke($1)', [
      readOnly.id,
    ]);
    await expect(
      runtime.query(
        "SELECT public.kleva_platform_admin_packages($1,NULL,'ALL','ALL',1,25)",
        [revoked],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('reverts and reapplies the additive package migration without package data present', async () => {
    const disposable = await createIntegrationDatabase();
    const source = await disposable.migrator();
    try {
      await source.runMigrations();
      await source.undoLastMigration();
      await source.runMigrations();
      const [exists] = await source.query<Array<{ exists: boolean }>>(
        "SELECT to_regprocedure('public.kleva_platform_admin_package_mutate(text,text,uuid,text,jsonb,text)') IS NOT NULL AS exists",
      );
      expect(exists.exists).toBe(true);
    } finally {
      await disposable.close();
    }
  });
});
