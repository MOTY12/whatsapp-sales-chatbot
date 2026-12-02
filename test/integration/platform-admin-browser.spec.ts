import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import type { Server } from 'node:http';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { DataSource } from 'typeorm';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from '../../apps/merchant-dashboard/node_modules/playwright';
import { AuthModule } from '../../src/Auth/auth.module';
import { createIntegrationDatabase } from './postgres';
import { seedTenant } from './fixtures';
import { clientId, clientSecret, startIdentityProvider } from './oidc-fixture';

jest.setTimeout(120_000);

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port.');
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function waitFor(url: string, process: ChildProcess) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (process.exitCode !== null)
      throw new Error('Platform admin Next.js process exited before ready.');
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // The app is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Platform admin Next.js process did not become ready.');
}

describe('platform admin package browser acceptance', () => {
  let fixture: Awaited<ReturnType<typeof createIntegrationDatabase>>;
  let migrator: DataSource;
  let runtime: DataSource;
  let app: INestApplication;
  let provider: Awaited<ReturnType<typeof startIdentityProvider>>;
  let browser: Browser;
  let nextProcess: ChildProcess | undefined;
  let ownerContext: BrowserContext | undefined;
  let ownerPage: Page | undefined;
  let ownerId = '';
  let workdir = '';
  const env = { ...process.env };

  beforeAll(async () => {
    fixture = await createIntegrationDatabase();
    migrator = await fixture.migrator();
    await migrator.runMigrations();
    await fixture.grantRuntimeAccess(migrator);
    const merchant = await fixture.merchantCredentials(migrator);
    provider = await startIdentityProvider();

    runtime = await fixture.runtime();
    const db = runtime.options;
    if (db.type !== 'postgres' || typeof db.password !== 'string')
      throw new Error('Expected disposable PostgreSQL runtime credentials.');

    const frontendPort = await freePort();
    const frontendOrigin = `http://localhost:${frontendPort}`;
    const settings: Record<string, string> = {
      NODE_ENV: 'test',
      DATABASE_HOST: String(db.host),
      DATABASE_PORT: String(db.port),
      DATABASE_USER: String(db.username),
      DATABASE_PASSWORD: db.password,
      DATABASE_NAME: String(db.database),
      DATABASE_SSL: 'false',
      MERCHANT_DATABASE_USER: merchant.username,
      MERCHANT_DATABASE_PASSWORD: merchant.password,
      IDENTITY_DATABASE_USER: merchant.identityUsername,
      IDENTITY_DATABASE_PASSWORD: merchant.identityPassword,
      OIDC_ISSUER: provider.issuer,
      OIDC_CLIENT_ID: clientId,
      OIDC_CLIENT_SECRET: clientSecret,
      OIDC_REDIRECT_URI: `${frontendOrigin}/auth/callback`,
      DASHBOARD_PUBLIC_ORIGIN: frontendOrigin,
      PLATFORM_ADMIN_PUBLIC_ORIGIN: frontendOrigin,
      PLATFORM_ADMIN_REDIRECT_URI: `${frontendOrigin}/platform/admin/auth/callback`,
      PLATFORM_ADMIN_ALLOWED_ORIGINS: '',
      PLATFORM_ADMIN_PACKAGE_WRITES_ENABLED: 'true',
      PLATFORM_ADMIN_PACKAGE_RECENT_AUTH_ENABLED: 'true',
      PLATFORM_ADMIN_PACKAGE_APPROVAL_ENABLED: 'true',
      PLATFORM_ADMIN_INVOICE_READ_ENABLED: 'true',
      PLATFORM_ADMIN_INVOICE_CREATE_ENABLED: 'true',
      PLATFORM_ADMIN_INVOICE_ISSUE_ENABLED: 'true',
      PLATFORM_ADMIN_INVOICE_RECENT_AUTH_ENABLED: 'true',
      PLATFORM_ADMIN_PAYMENT_READ_ENABLED: 'true',
      PLATFORM_ADMIN_RECONCILIATION_READ_ENABLED: 'true',
      PLATFORM_ADMIN_FINANCE_READ_ENABLED: 'true',
      REDIS_URL: process.env.KLEVA_TEST_REDIS_URL ?? 'redis://127.0.0.1:56379',
      KLEVA_NEXT_DIST_DIR: `.next-platform-admin-e2e-${process.pid}`,
    };
    jest.replaceProperty(process, 'env', { ...env, ...settings });

    const [operator] = await migrator.query<Array<{ id: string }>>(
      'SELECT public.kleva_platform_operator_provision($1,$2,$3,$4,$5) AS id',
      [
        provider.issuer,
        'package-admin',
        'packages@example.test',
        'Package Admin',
        'PLATFORM_ADMIN',
      ],
    );
    ownerId = operator.id;
    await migrator.query(
      'SELECT public.kleva_platform_operator_permissions_set($1,$2::text[])',
      [
        ownerId,
        [
          'platform.overview.read',
          'platform.package.read',
          'platform.package.create',
          'platform.package.version.create',
          'platform.package.approve',
          'platform.invoice.read',
          'platform.invoice.create',
          'platform.invoice.issue',
          'platform.payment.read',
          'platform.billing.reconciliation.read',
          'platform.finance.read',
        ],
      ],
    );
    await migrator.query(
      'SELECT public.kleva_platform_operator_provision($1,$2,$3,$4,$5)',
      [
        provider.issuer,
        'read-only-operator',
        'readonly@example.test',
        'Read Only',
        'READ_ONLY_AUDITOR',
      ],
    );

    app = await NestFactory.create(AuthModule, {
      logger: false,
      abortOnError: false,
    });
    await app.listen(0, '127.0.0.1');
    const httpServer = app.getHttpServer() as Server;
    const apiAddress = httpServer.address();
    if (!apiAddress || typeof apiAddress === 'string')
      throw new Error('Nest API did not bind a local test port.');

    const appDir = path.resolve(process.cwd(), 'apps/platform-admin');
    workdir = appDir;
    const nextBin = path.join(appDir, 'node_modules/next/dist/bin/next');
    nextProcess = spawn(
      process.execPath,
      [
        '--experimental-vm-modules',
        nextBin,
        'dev',
        '--webpack',
        '--hostname',
        '127.0.0.1',
        '--port',
        String(frontendPort),
      ],
      {
        cwd: appDir,
        detached: true,
        env: {
          ...process.env,
          PORT: String(frontendPort),
          PLATFORM_ADMIN_BACKEND_ORIGIN: `http://127.0.0.1:${apiAddress.port}`,
          PLATFORM_ADMIN_PUBLIC_ORIGIN: frontendOrigin,
          KLEVA_NEXT_DIST_DIR: settings.KLEVA_NEXT_DIST_DIR,
        },
        stdio: 'ignore',
      },
    );
    await waitFor(`${frontendOrigin}/`, nextProcess);
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  });

  afterAll(async () => {
    await ownerContext?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    if (nextProcess?.pid) {
      try {
        process.kill(-nextProcess.pid, 'SIGTERM');
      } catch {
        nextProcess.kill('SIGTERM');
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    await app?.close().catch(() => undefined);
    await provider?.close().catch(() => undefined);
    await fixture?.close().catch(() => undefined);
    jest.restoreAllMocks();
    if (workdir)
      await rm(path.join(workdir, `.next-platform-admin-e2e-${process.pid}`), {
        recursive: true,
        force: true,
      }).catch(() => undefined);
  });

  it('creates, versions, approves and audits packages through the real dashboard and PostgreSQL API', async () => {
    const frontendPort = Number(
      process.env.PLATFORM_ADMIN_PUBLIC_ORIGIN?.split(':').at(-1),
    );
    const frontendOrigin = `http://localhost:${frontendPort}`;
    ownerContext = await browser.newContext();
    ownerPage = await ownerContext.newPage();
    ownerPage.setDefaultTimeout(8_000);
    await ownerPage.goto(frontendOrigin);
    await ownerPage.getByRole('link', { name: 'Continue with Google' }).click();
    await ownerPage.waitForURL('**/admin');
    const cookieNames = (await ownerContext.cookies(frontendOrigin)).map(
      (cookie) => cookie.name,
    );
    expect(cookieNames).toContain('kleva_platform_admin_session');
    const [sessionCount] = await migrator.query<Array<{ count: number }>>(
      'SELECT count(*)::integer AS count FROM public.platform_admin_sessions WHERE operator_id=$1 AND revoked_at IS NULL',
      [ownerId],
    );
    expect(sessionCount.count).toBeGreaterThan(0);
    await ownerPage.goto(`${frontendOrigin}/admin/packages`);
    await ownerPage
      .getByRole('heading', { name: 'Packages', exact: true })
      .waitFor();
    const currentOperator = await ownerPage.evaluate(async () => {
      const response = await fetch('/api/admin/me');
      const body: unknown = await response.json();
      if (!body || typeof body !== 'object') {
        throw new Error('Operator profile response was invalid.');
      }
      return body as {
        permissions: string[];
        packageWritesEnabled: boolean;
      };
    });
    expect(currentOperator.permissions).toContain('platform.package.create');
    expect(currentOperator.packageWritesEnabled).toBe(true);
    await ownerPage.getByRole('link', { name: 'Create package' }).click();

    const packageKey = `browser-${randomBytes(4).toString('hex')}`;
    await ownerPage.getByLabel('Package key').fill(packageKey);
    await ownerPage
      .getByLabel('Package name')
      .fill('Browser Acceptance Package');
    await ownerPage
      .getByLabel('Description')
      .fill('Disposable browser acceptance terms.');
    await ownerPage.getByLabel('Exact price (NGN)').fill('12500.00');
    await ownerPage.getByLabel('Monthly AI input tokens').fill('10000');
    await ownerPage.getByLabel('Monthly AI output tokens').fill('5000');
    await ownerPage.getByLabel('Monthly embedding allowance').fill('2000');
    await ownerPage.getByLabel('AI token ceiling per request').fill('1000');
    await ownerPage
      .getByLabel('Coverage details (JSON object)')
      .fill('{"channel":"email","hours":"weekday"}');
    const creationResponse = ownerPage.waitForResponse(
      (response) =>
        response.url().endsWith('/api/admin/packages') &&
        response.request().method() === 'POST',
      { timeout: 10_000 },
    );
    await ownerPage.getByRole('button', { name: 'Create package' }).click();
    const response = await creationResponse;
    if (!response.ok())
      throw new Error(
        `Package API returned ${response.status()}: ${await response.text()}`,
      );
    const created = (await response.json()) as { packageId: string };
    expect(created.packageId).toMatch(/^[0-9a-f-]{36}$/i);
    await ownerPage.goto(
      `${frontendOrigin}/admin/packages/${created.packageId}`,
    );
    await ownerPage
      .getByRole('heading', { name: packageKey, exact: true })
      .waitFor();
    await ownerPage.getByText('12500.00').waitFor();

    const [saved] = await migrator.query<
      Array<{ id: string; current_version: number }>
    >(
      'SELECT id,current_version FROM public.commercial_pilot_packages WHERE package_key=$1',
      [packageKey],
    );
    expect(saved?.id).toBeTruthy();
    expect(saved.current_version).toBe(1);

    await ownerPage.getByRole('link', { name: 'Create version' }).click();
    await ownerPage
      .getByLabel('Name')
      .fill('Browser Acceptance Package Revised');
    await ownerPage
      .getByLabel('Description')
      .fill('Second immutable term proposal.');
    await ownerPage.getByLabel('Exact price (NGN)').fill('14500.50');
    await ownerPage.getByRole('button', { name: 'Create version' }).click();
    await ownerPage.getByRole('heading', { name: packageKey }).waitFor();
    await ownerPage.getByText('Browser Acceptance Package Revised').waitFor();

    ownerPage.on('dialog', (dialog) => dialog.accept());
    const latestVersion = ownerPage.getByRole('row', {
      name: /2 Browser Acceptance Package Revised/,
    });
    await latestVersion.getByRole('button', { name: 'Approve' }).click();
    try {
      await ownerPage.waitForURL(
        (url) => new URL(url).searchParams.get('approval') === 'ready',
      );
    } catch {
      throw new Error(
        `Approval reauthentication stopped at ${ownerPage.url()}: ${await ownerPage.locator('body').innerText()}`,
      );
    }
    await latestVersion.getByRole('button', { name: 'Approve' }).click();
    await ownerPage.getByText('APPROVED', { exact: true }).waitFor();
    await ownerPage.getByText('PACKAGE_APPROVE').waitFor();
    await ownerPage.getByText(ownerId, { exact: true }).first().waitFor();

    const [approved] = await migrator.query<
      Array<{ version: number; status: string; price: string }>
    >(
      `SELECT v.version,v.status,v.proposed_price::text AS price
       FROM public.commercial_pilot_package_versions v WHERE v.package_id=$1 ORDER BY v.version DESC LIMIT 1`,
      [saved.id],
    );
    expect(approved).toMatchObject({
      version: 2,
      status: 'APPROVED',
      price: '14500.50',
    });
    await expect(
      migrator.query(
        "UPDATE public.commercial_pilot_package_versions SET name='tampered' WHERE package_id=$1 AND version=2",
        [saved.id],
      ),
    ).rejects.toMatchObject({ code: '55000' });

    const invoiceBusiness = await seedTenant(migrator, 2);
    const [invoiceEnrollment] = await migrator.query<Array<{ id: string }>>(
      `INSERT INTO public.commercial_pilot_enrollments(
         business_id,package_version_id,package_key,package_version,package_name,
         agreed_price,currency,pilot_days,channels,allowances,per_request_ai_tokens,
         support_coverage,agreement_version,status,offer_key,offered_by,approved_by,
         approved_at,pilot_start_at,pilot_end_at
       )
       SELECT $1,v.id,p.package_key,v.version,v.name,v.proposed_price,v.currency,
         v.pilot_days,v.channels,v.allowances,v.per_request_ai_tokens,v.support_coverage,
         'browser-fixture-v1','APPROVED',$2,'controlled-test-fixture','controlled-test-fixture',
         now(),now(),now()+make_interval(days=>v.pilot_days)
       FROM public.commercial_pilot_package_versions v
       JOIN public.commercial_pilot_packages p ON p.id=v.package_id
       WHERE p.id=$3 AND v.version=2
       RETURNING id`,
      [invoiceBusiness.business.id, randomUUID(), saved.id],
    );
    expect(invoiceEnrollment?.id).toBeTruthy();
    await ownerPage.goto(`${frontendOrigin}/admin/invoices`);
    await ownerPage
      .getByRole('heading', { name: 'Invoices', exact: true })
      .waitFor();
    await ownerPage.getByRole('link', { name: 'Create invoice' }).click();
    await ownerPage
      .getByLabel('Approved commercial agreement')
      .selectOption(invoiceEnrollment.id);
    await ownerPage.getByText(/Agreed amount: NGN 14,500\.50/).waitFor();
    const invoiceReference = `WEB-${randomBytes(4).toString('hex')}`;
    await ownerPage.getByLabel('Invoice reference').fill(invoiceReference);
    await ownerPage
      .getByLabel('Due date')
      .fill(new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 16));
    await ownerPage
      .getByLabel('Description')
      .fill('Browser acceptance invoice draft.');
    await ownerPage
      .getByRole('button', { name: 'Create invoice draft' })
      .click();
    await ownerPage
      .getByRole('heading', { name: invoiceReference, exact: true })
      .waitFor();
    await ownerPage.getByText(/INVOICE\s·\sDRAFT/).waitFor();
    await ownerPage.getByText('NGN 14,500.50').first().waitFor();
    const [draftInvoice] = await migrator.query<
      Array<{
        id: string;
        amount: string;
        status: string;
        issued_by: string | null;
      }>
    >(
      'SELECT id,amount::text,status,issued_by FROM public.commercial_pilot_invoices WHERE invoice_reference=$1',
      [invoiceReference],
    );
    expect(draftInvoice).toMatchObject({
      amount: '14500.50',
      status: 'DRAFT',
      issued_by: null,
    });
    await ownerPage
      .getByRole('button', { name: 'Review and issue invoice' })
      .click();
    await ownerPage.waitForURL(
      (url) => new URL(url).searchParams.get('issue') === 'ready',
    );
    await ownerPage
      .getByText(/Review the agreement and invoice amount below/)
      .waitFor();
    await ownerPage
      .getByRole('button', { name: 'Confirm and issue invoice' })
      .click();
    await ownerPage.getByText(/INVOICE\s·\sISSUED/).waitFor();
    const [issuedInvoice] = await migrator.query<
      Array<{ status: string; issued_by: string | null }>
    >(
      'SELECT status,issued_by FROM public.commercial_pilot_invoices WHERE id=$1',
      [draftInvoice.id],
    );
    expect(issuedInvoice).toEqual({
      status: 'ISSUED',
      issued_by: `platform_operator:${ownerId}`,
    });
    await ownerPage.goto(`${frontendOrigin}/admin/finance`);
    await ownerPage
      .getByRole('heading', { name: 'Finance overview' })
      .waitFor();
    await ownerPage.getByText('Issued invoice value').waitFor();

    const readonlyContext = await browser.newContext();
    try {
      provider.setBrowserSubject('read-only-operator');
      const readonlyPage = await readonlyContext.newPage();
      await readonlyPage.goto(frontendOrigin);
      await readonlyPage
        .getByRole('link', { name: 'Continue with Google' })
        .click();
      await readonlyPage.waitForURL('**/admin');
      await readonlyPage.waitForLoadState('networkidle');
      const denied = await readonlyPage.evaluate(async () => {
        const csrf =
          document.cookie
            .split('; ')
            .find((part) => part.includes('platform_admin_csrf='))
            ?.split('=')
            .slice(1)
            .join('=') ?? '';
        const response = await fetch('/api/admin/packages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrf,
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({
            packageKey: 'forbidden-browser',
            name: 'Forbidden',
            description: '',
            price: '1.00',
            billingPeriod: 'MONTHLY',
            pilotDays: 30,
            channels: ['WEBSITE'],
            allowances: {
              aiInputTokens: 0,
              aiOutputTokens: 0,
              embeddingTokens: 0,
            },
            perRequestAiTokens: 0,
            supportCoverage: {},
          }),
        });
        return response.status;
      });
      expect(denied).toBe(401);
    } finally {
      await readonlyContext.close();
    }

    await migrator.query('SELECT public.kleva_platform_operator_revoke($1)', [
      ownerId,
    ]);
    expect(
      await ownerPage.evaluate(
        async () => (await fetch('/api/admin/me')).status,
      ),
    ).toBe(401);
  });
});
