import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { platformAdminConfig } from '../config/env';
import { MerchantOidcClient, OidcStageFailure } from './oidc-client';

const opaquePattern = /^[A-Za-z0-9_-]{43}$/;
const token = () => randomBytes(32).toString('base64url');
const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

export type PlatformAdminPrincipal = {
  id: string;
  email: string | null;
  displayName: string;
  preset: string;
  permissions: string[];
  expiresAt: string;
  sessionDigest: string;
};

@Injectable()
export class PlatformAdminService {
  private readonly logger = new Logger(PlatformAdminService.name);

  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly oidc: MerchantOidcClient,
  ) {}

  private config() {
    const config = platformAdminConfig();
    if (!config)
      throw new ServiceUnavailableException(
        'Platform administration is not configured.',
      );
    return config;
  }

  async startLogin() {
    const config = this.config();
    const state = token();
    const binding = token();
    const nonce = token();
    const verifier = token();
    try {
      const authorization = await this.oidc.authorizationUrl(
        config.redirect,
        state,
        nonce,
        verifier,
      );
      await this.database.query(
        'SELECT public.kleva_platform_admin_attempt_create($1,$2,$3,$4)',
        [digest(state), digest(binding), nonce, verifier],
      );
      return { url: authorization.href, binding, config };
    } catch (error) {
      this.logger.warn({
        event: 'platform_admin.login_start_failed',
        category:
          error instanceof OidcStageFailure
            ? error.category
            : 'ATTEMPT_PERSIST_FAILED',
      });
      throw new ServiceUnavailableException(
        'Platform sign-in is temporarily unavailable.',
      );
    }
  }

  async finishLogin(query: string, binding?: string) {
    const config = this.config();
    const callback = new URL(config.redirect.href);
    callback.search = query.startsWith('?') ? query.slice(1) : query;
    const states = callback.searchParams.getAll('state');
    if (
      states.length !== 1 ||
      !opaquePattern.test(states[0]) ||
      !binding ||
      !opaquePattern.test(binding)
    ) {
      throw new BadRequestException(
        'Invalid or expired operator sign-in attempt.',
      );
    }
    let attempts: Array<{ nonce: string; verifier: string }>;
    try {
      attempts = await this.database.query(
        'SELECT * FROM public.kleva_platform_admin_attempt_consume($1,$2)',
        [digest(states[0]), digest(binding)],
      );
    } catch {
      throw new ServiceUnavailableException(
        'Platform sign-in is temporarily unavailable.',
      );
    }
    const attempt = attempts[0];
    if (!attempt)
      throw new BadRequestException(
        'Invalid or expired operator sign-in attempt.',
      );

    let identity: Awaited<ReturnType<MerchantOidcClient['verifyCallback']>>;
    try {
      identity = await this.oidc.verifyCallback(
        callback,
        states[0],
        attempt.nonce,
        attempt.verifier,
      );
    } catch (error) {
      this.logger.warn({
        event: 'platform_admin.identity_verification_failed',
        category:
          error instanceof OidcStageFailure
            ? error.category
            : 'OIDC_CALLBACK_INVALID',
      });
      throw new UnauthorizedException('Identity provider verification failed.');
    }
    if (
      !identity.emailVerified ||
      !identity.email ||
      identity.email.length > 320
    ) {
      throw new UnauthorizedException('A verified identity is required.');
    }
    const session = token();
    const csrf = token();
    let rows: Array<{ operator: Record<string, unknown> | null }>;
    try {
      rows = await this.database.query(
        'SELECT public.kleva_platform_admin_session_issue($1,$2,$3,$4,$5,$6) AS operator',
        [
          identity.issuer,
          identity.subject,
          identity.email,
          identity.fullName?.slice(0, 120) ?? null,
          digest(session),
          digest(csrf),
        ],
      );
    } catch {
      throw new ServiceUnavailableException(
        'Platform sign-in is temporarily unavailable.',
      );
    }
    if (!rows[0]?.operator) {
      this.logger.warn({
        event: 'platform_admin.login_denied',
        category: 'OPERATOR_NOT_PROVISIONED',
      });
      throw new UnauthorizedException(
        'This identity has not been provisioned for platform administration.',
      );
    }
    return { session, csrf, operator: rows[0].operator, config };
  }

  async authenticate(session?: string): Promise<PlatformAdminPrincipal> {
    if (!session || !opaquePattern.test(session))
      throw new UnauthorizedException();
    try {
      const rows = await this.database.query<
        Array<{
          operator: Omit<PlatformAdminPrincipal, 'sessionDigest'> | null;
        }>
      >('SELECT public.kleva_platform_admin_session_read($1) AS operator', [
        digest(session),
      ]);
      const operator = rows[0]?.operator;
      if (!operator) throw new UnauthorizedException();
      return { ...operator, sessionDigest: digest(session) };
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new ServiceUnavailableException(
        'Platform session validation is unavailable.',
      );
    }
  }

  async csrfValid(principal: PlatformAdminPrincipal, csrf: string) {
    if (!opaquePattern.test(csrf)) return false;
    const rows = await this.database.query<Array<{ valid: boolean }>>(
      'SELECT public.kleva_platform_admin_csrf_valid($1,$2) AS valid',
      [principal.sessionDigest, digest(csrf)],
    );
    return rows[0]?.valid === true;
  }

  async logout(principal: PlatformAdminPrincipal, csrf: string) {
    if (!(await this.csrfValid(principal, csrf)))
      throw new UnauthorizedException('Invalid operator session.');
    await this.database.query(
      'SELECT public.kleva_platform_admin_session_revoke($1,$2)',
      [principal.sessionDigest, digest(csrf)],
    );
  }

  async overview(principal: PlatformAdminPrincipal) {
    if (!principal.permissions.includes('platform.overview.read'))
      throw new UnauthorizedException();
    const rows = await this.database.query<
      Array<{ result: Record<string, unknown> }>
    >('SELECT public.kleva_platform_admin_overview($1) AS result', [
      principal.sessionDigest,
    ]);
    return rows[0]?.result ?? {};
  }

  async businesses(
    principal: PlatformAdminPrincipal,
    query: {
      search?: string;
      status?: string;
      page?: string;
      pageSize?: string;
    },
  ) {
    if (!principal.permissions.includes('platform.business.read'))
      throw new UnauthorizedException();
    const search = query.search?.trim() || null;
    const status = query.status ?? 'ALL';
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 25);
    if (
      (search && search.length > 120) ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > 10_000 ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100 ||
      !['ALL', 'active', 'inactive', 'suspended'].includes(status)
    ) {
      throw new BadRequestException('Invalid business directory filters.');
    }
    const rows = await this.database.query<
      Array<{ result: Record<string, unknown> }>
    >(
      'SELECT public.kleva_platform_admin_businesses($1,$2,$3,$4,$5) AS result',
      [principal.sessionDigest, search, status, page, pageSize],
    );
    return rows[0]?.result ?? { items: [], page, pageSize, total: 0 };
  }
}
