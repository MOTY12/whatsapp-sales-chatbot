import 'dotenv/config';
import { DataSource } from 'typeorm';
import { databaseOptions } from './options';
import { errorCode } from '../config/logging';

const migrationRolePattern = /^kleva_migration(?:_[a-z0-9_]+)?$/;
const presets = new Set([
  'PLATFORM_ADMIN',
  'COMMERCIAL_MANAGER',
  'FINANCE_OFFICER',
  'SUPPORT_OPERATOR',
  'READ_ONLY_AUDITOR',
]);
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const permissions = new Set([
  'platform.overview.read',
  'platform.business.read',
  'platform.commercial.read',
  'platform.finance.read',
  'platform.usage.read',
  'platform.operations.read',
  'platform.audit.read',
  'platform.support.manage',
  'platform.operator.manage',
  'platform.notification.manage',
  'platform.package.read',
  'platform.package.create',
  'platform.package.version.create',
  'platform.package.approve',
  'platform.invoice.read',
  'platform.invoice.create',
  'platform.invoice.issue',
  'platform.payment.read',
  'platform.billing.reconciliation.read',
]);

async function run() {
  const [command, ...args] = process.argv.slice(2);
  const username =
    process.env.PLATFORM_OPERATOR_PROVISION_DATABASE_USER?.trim();
  const password = process.env.PLATFORM_OPERATOR_PROVISION_DATABASE_PASSWORD;
  if (!username || !migrationRolePattern.test(username) || !password?.trim()) {
    throw new Error(
      'Configure a dedicated migration-role credential for platform operator provisioning.',
    );
  }
  const source = new DataSource({ ...databaseOptions(), username, password });
  try {
    await source.initialize();
    if (command === 'provision') {
      const [issuer, subject, email, displayName, preset] = args;
      if (
        args.length !== 5 ||
        !issuer ||
        !subject ||
        subject.length > 255 ||
        !email?.trim() ||
        !displayName?.trim() ||
        displayName.length > 120 ||
        !presets.has(preset)
      ) {
        throw new Error(
          'provision expects issuer, OIDC subject, verified email, display name, and an approved preset.',
        );
      }
      const parsedIssuer = new URL(issuer);
      if (
        parsedIssuer.protocol !== 'https:' &&
        !(
          parsedIssuer.protocol === 'http:' &&
          ['localhost', '127.0.0.1'].includes(parsedIssuer.hostname)
        )
      ) {
        throw new Error(
          'OIDC issuer must use HTTPS (local HTTP is allowed for development).',
        );
      }
      if (
        email &&
        (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      ) {
        throw new Error('Verified email is invalid.');
      }
      const rows = await source.query<Array<{ operator_id: string }>>(
        'SELECT public.kleva_platform_operator_provision($1,$2,$3,$4,$5) AS operator_id',
        [parsedIssuer.href, subject, email || null, displayName.trim(), preset],
      );
      console.log(
        JSON.stringify({
          event: 'platform_admin.operator_provisioned',
          operatorId: rows[0]?.operator_id,
          preset,
        }),
      );
    } else if (command === 'revoke') {
      if (args.length !== 1 || !uuid.test(args[0]))
        throw new Error('revoke expects an operator UUID.');
      const rows = await source.query<Array<{ revoked: boolean }>>(
        'SELECT public.kleva_platform_operator_revoke($1) AS revoked',
        args,
      );
      console.log(
        JSON.stringify({
          event: 'platform_admin.operator_revoke_completed',
          revoked: rows[0]?.revoked === true,
        }),
      );
    } else if (command === 'permissions-set') {
      if (args.length !== 2 || !uuid.test(args[0]))
        throw new Error(
          'permissions-set expects an operator UUID and a comma-separated permission list.',
        );
      const values = args[1].split(',').map((value) => value.trim());
      if (
        !values.length ||
        values.some((value) => !permissions.has(value)) ||
        new Set(values).size !== values.length
      )
        throw new Error(
          'Permission list contains an unsupported or duplicate permission.',
        );
      await source.query(
        'SELECT public.kleva_platform_operator_permissions_set($1,$2::text[])',
        [args[0], values],
      );
      console.log(
        JSON.stringify({
          event: 'platform_admin.operator_permissions_updated',
          operatorId: args[0],
          permissions: values,
          activeSessionsRevoked: true,
        }),
      );
    } else {
      throw new Error(
        'Supported commands: provision, revoke, permissions-set.',
      );
    }
  } catch (error) {
    const code = errorCode(error);
    console.error(
      code
        ? `Platform operator command failed (${code}). Check provisioning authority and identity state.`
        : error instanceof Error
          ? error.message
          : 'Platform operator command failed.',
    );
    process.exitCode = 1;
  } finally {
    if (source.isInitialized) await source.destroy();
  }
}

void run().catch(() => {
  console.error(
    'Platform operator provisioning could not start. Check the dedicated migration-role configuration.',
  );
  process.exitCode = 1;
});
