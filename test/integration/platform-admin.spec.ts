import { createHash, randomBytes } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { createIntegrationDatabase } from './postgres';

const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');

describe('platform-admin database authorization', () => {
  let fixture: Awaited<ReturnType<typeof createIntegrationDatabase>>;
  let migrator: DataSource;
  let runtime: DataSource;

  beforeAll(async () => {
    fixture = await createIntegrationDatabase();
    migrator = await fixture.migrator();
    await migrator.runMigrations();
    runtime = await fixture.runtime();
  });

  afterAll(async () => {
    await fixture?.close();
  });

  it('isolates operator read permissions and revokes active sessions', async () => {
    const provision = async (subject: string, preset: string) => {
      const [row] = await migrator.query<Array<{ id: string }>>(
        'SELECT public.kleva_platform_operator_provision($1,$2,$3,$4,$5) AS id',
        [
          'https://accounts.google.com/',
          subject,
          `${subject}@example.test`,
          subject,
          preset,
        ],
      );
      return row.id as string;
    };
    await provision('finance-admin', 'PLATFORM_ADMIN');
    const supportId = await provision('support-operator', 'SUPPORT_OPERATOR');

    const operatorSession = async (subject: string) => {
      const sessionHash = hash(secret());
      const csrfHash = hash(secret());
      const rows = await runtime.query<
        Array<{ operator: Record<string, unknown> | null }>
      >(
        'SELECT public.kleva_platform_admin_session_issue($1,$2,$3,$4,$5,$6) AS operator',
        [
          'https://accounts.google.com/',
          subject,
          `${subject}@example.test`,
          subject,
          sessionHash,
          csrfHash,
        ],
      );
      expect(rows[0]?.operator).toBeTruthy();
      return { sessionHash, csrfHash };
    };

    const finance = await operatorSession('finance-admin');
    const support = await operatorSession('support-operator');
    const [financeOverview] = await runtime.query<
      Array<{ result: Record<string, unknown> }>
    >('SELECT public.kleva_platform_admin_overview($1) AS result', [
      finance.sessionHash,
    ]);
    const [supportOverview] = await runtime.query<
      Array<{ result: Record<string, unknown> }>
    >('SELECT public.kleva_platform_admin_overview($1) AS result', [
      support.sessionHash,
    ]);
    expect(financeOverview.result).toHaveProperty('confirmedCollections');
    expect(supportOverview.result).not.toHaveProperty('confirmedCollections');
    expect(supportOverview.result).not.toHaveProperty('outstandingInvoices');

    const [directory] = await runtime.query<
      Array<{ result: Record<string, unknown> }>
    >(
      'SELECT public.kleva_platform_admin_businesses($1,$2,$3,$4,$5) AS result',
      [support.sessionHash, null, 'ALL', 1, 25],
    );
    expect(directory.result).toEqual({
      items: [],
      page: 1,
      pageSize: 25,
      total: 0,
    });

    await expect(
      runtime.query('SELECT * FROM public.platform_admin_operators'),
    ).rejects.toMatchObject({ code: '42501' });

    const [revoked] = await migrator.query<Array<{ revoked: boolean }>>(
      'SELECT public.kleva_platform_operator_revoke($1) AS revoked',
      [supportId],
    );
    expect(revoked.revoked).toBe(true);
    const [session] = await runtime.query<
      Array<{ operator: Record<string, unknown> | null }>
    >('SELECT public.kleva_platform_admin_session_read($1) AS operator', [
      support.sessionHash,
    ]);
    expect(session.operator).toBeNull();
  });
});
