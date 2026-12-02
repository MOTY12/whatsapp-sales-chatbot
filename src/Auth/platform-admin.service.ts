import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'node:crypto';
import type { DataSource } from 'typeorm';
import {
  platformAdminConfig,
  platformAdminInvoiceFeatures,
  platformAdminPackageFeatures,
} from '../config/env';
import { MerchantOidcClient, OidcStageFailure } from './oidc-client';

const opaquePattern = /^[A-Za-z0-9_-]{43}$/;
const token = () => randomBytes(32).toString('base64url');
const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const moneyPattern = /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/;
function databaseErrorCode(error: unknown) {
  if (!error || typeof error !== 'object') return '';
  const record = error as Record<string, unknown>;
  const driver = record.driverError;
  const value =
    typeof record.code === 'string'
      ? record.code
      : driver && typeof driver === 'object' && 'code' in driver
        ? (driver as Record<string, unknown>).code
        : '';
  return typeof value === 'string' && /^[A-Z0-9_]{4,40}$/.test(value)
    ? value
    : '';
}

type PackageTerms = {
  name: string;
  description: string;
  price: string;
  billingPeriod: 'PILOT' | 'MONTHLY';
  pilotDays: number;
  channels: Array<'WEBSITE' | 'WHATSAPP'>;
  allowances: {
    aiInputTokens: number;
    aiOutputTokens: number;
    embeddingTokens: number;
    whatsappOutbound?: number;
  };
  perRequestAiTokens: number;
  supportCoverage: Record<string, unknown>;
};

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
        providerCode:
          error instanceof OidcStageFailure ? error.providerCode : undefined,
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
    let reauthAttempts: Array<{
      nonce: string;
      verifier: string;
      operator_id: string;
      session_hash: string;
      package_id: string;
      version_id: string;
      operator_issuer: string;
      operator_subject: string;
    }> = [];
    if (binding && opaquePattern.test(binding)) {
      try {
        reauthAttempts = await this.database.query(
          'SELECT * FROM public.kleva_platform_admin_package_reauth_consume($1,$2)',
          [digest(states[0]), digest(binding)],
        );
      } catch {
        throw new ServiceUnavailableException(
          'Platform sign-in is temporarily unavailable.',
        );
      }
    }
    const reauthAttempt = reauthAttempts[0];
    if (reauthAttempt) {
      let identity: Awaited<ReturnType<MerchantOidcClient['verifyCallback']>>;
      try {
        identity = await this.oidc.verifyCallback(
          callback,
          states[0],
          reauthAttempt.nonce,
          reauthAttempt.verifier,
        );
      } catch (error) {
        this.logger.warn({
          event: 'platform_admin.reauthentication_failed',
          category:
            error instanceof OidcStageFailure
              ? error.category
              : 'OIDC_CALLBACK_INVALID',
        });
        throw new UnauthorizedException('Recent identity verification failed.');
      }
      const authTime = identity.authTime;
      const now = Math.floor(Date.now() / 1000);
      if (
        identity.issuer !== reauthAttempt.operator_issuer ||
        identity.subject !== reauthAttempt.operator_subject ||
        authTime === undefined ||
        authTime > now + 30 ||
        authTime < now - 300
      ) {
        throw new UnauthorizedException(
          'Recent authentication could not be verified. Start approval again.',
        );
      }
      const proof = token();
      try {
        await this.database.query(
          'SELECT public.kleva_platform_admin_package_proof_issue($1,$2,$3,$4,$5,$6)',
          [
            digest(proof),
            reauthAttempt.operator_id,
            reauthAttempt.session_hash,
            reauthAttempt.package_id,
            reauthAttempt.version_id,
            authTime,
          ],
        );
      } catch {
        throw new UnauthorizedException(
          'Recent authentication could not be bound to this package approval.',
        );
      }
      return {
        kind: 'approval' as const,
        proof,
        packageId: reauthAttempt.package_id,
        config,
      };
    }

    let invoiceReauthAttempts: Array<{
      nonce: string;
      verifier: string;
      operator_id: string;
      session_hash: string;
      invoice_id: string;
      invoice_snapshot: Record<string, unknown>;
      operator_issuer: string;
      operator_subject: string;
    }> = [];
    try {
      invoiceReauthAttempts = await this.database.query(
        'SELECT * FROM public.kleva_platform_admin_invoice_reauth_consume($1,$2)',
        [digest(states[0]), digest(binding)],
      );
    } catch (error) {
      this.logger.warn({
        event: 'platform_admin.invoice_reauthentication_lookup_failed',
        code: databaseErrorCode(error) || undefined,
      });
      throw new ServiceUnavailableException(
        'Platform sign-in is temporarily unavailable.',
      );
    }
    const invoiceReauthAttempt = invoiceReauthAttempts[0];
    if (invoiceReauthAttempt) {
      let identity: Awaited<ReturnType<MerchantOidcClient['verifyCallback']>>;
      try {
        identity = await this.oidc.verifyCallback(
          callback,
          states[0],
          invoiceReauthAttempt.nonce,
          invoiceReauthAttempt.verifier,
        );
      } catch (error) {
        this.logger.warn({
          event: 'platform_admin.invoice_reauthentication_failed',
          category:
            error instanceof OidcStageFailure
              ? error.category
              : 'OIDC_CALLBACK_INVALID',
        });
        throw new UnauthorizedException('Recent identity verification failed.');
      }
      const authTime = identity.authTime;
      const now = Math.floor(Date.now() / 1000);
      if (
        identity.issuer !== invoiceReauthAttempt.operator_issuer ||
        identity.subject !== invoiceReauthAttempt.operator_subject ||
        authTime === undefined ||
        authTime > now + 30 ||
        authTime < now - 300
      ) {
        throw new UnauthorizedException(
          'Recent authentication could not be verified. Start invoice issuance again.',
        );
      }
      const proof = token();
      try {
        await this.database.query(
          'SELECT public.kleva_platform_admin_invoice_proof_issue($1,$2,$3,$4,$5::jsonb,$6)',
          [
            digest(proof),
            invoiceReauthAttempt.operator_id,
            invoiceReauthAttempt.session_hash,
            invoiceReauthAttempt.invoice_id,
            JSON.stringify(invoiceReauthAttempt.invoice_snapshot),
            authTime,
          ],
        );
      } catch {
        throw new UnauthorizedException(
          'Recent authentication could not be bound to this invoice.',
        );
      }
      return {
        kind: 'invoice_issue' as const,
        proof,
        invoiceId: invoiceReauthAttempt.invoice_id,
        config,
      };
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
    return {
      kind: 'login' as const,
      session,
      csrf,
      operator: rows[0].operator,
      config,
    };
  }

  async startPackageApprovalReauth(
    principal: PlatformAdminPrincipal,
    packageId: string,
    versionId: string,
  ) {
    if (!principal.permissions.includes('platform.package.approve'))
      throw new UnauthorizedException();
    if (!uuidPattern.test(packageId) || !uuidPattern.test(versionId))
      throw new BadRequestException('Invalid package or version id.');
    if (!platformAdminPackageFeatures().approvalEnabled)
      throw new ServiceUnavailableException(
        'Browser package approval is disabled until recent authentication is enabled.',
      );
    const config = this.config();
    const state = token();
    const binding = token();
    const nonce = token();
    const verifier = token();
    try {
      const url = await this.oidc.authorizationUrl(
        config.redirect,
        state,
        nonce,
        verifier,
        { recentAuthentication: true },
      );
      await this.database.query(
        'SELECT public.kleva_platform_admin_package_reauth_start($1,$2,$3,$4,$5,$6,$7)',
        [
          principal.sessionDigest,
          digest(state),
          digest(binding),
          nonce,
          verifier,
          packageId,
          versionId,
        ],
      );
      return { authorizationUrl: url.href, binding, config };
    } catch (error) {
      const code = databaseErrorCode(error);
      if (code === '22023' || code === '42501')
        throw new BadRequestException(
          'This package version is not eligible for approval.',
        );
      this.logger.warn({
        event: 'platform_admin.reauthentication_start_failed',
        category:
          error instanceof OidcStageFailure
            ? error.category
            : 'ATTEMPT_PERSIST_FAILED',
      });
      throw new ServiceUnavailableException(
        'Recent authentication is unavailable.',
      );
    }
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

  private packageFeatureEnabled(flag: string) {
    const features = platformAdminPackageFeatures();
    return flag === 'PLATFORM_ADMIN_PACKAGE_WRITES_ENABLED'
      ? features.writesEnabled
      : features.approvalEnabled;
  }

  async packages(
    principal: PlatformAdminPrincipal,
    query: Record<string, string | undefined>,
  ) {
    if (!principal.permissions.includes('platform.package.read'))
      throw new UnauthorizedException();
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 25);
    const status = query.status ?? 'ALL';
    const channel = query.channel ?? 'ALL';
    const search = query.search?.trim() || null;
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > 10_000 ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100 ||
      (search && search.length > 120) ||
      !['ALL', 'DRAFT', 'ACTIVE', 'RETIRED'].includes(status) ||
      !['ALL', 'WEBSITE', 'WHATSAPP'].includes(channel)
    )
      throw new BadRequestException('Invalid package filters.');
    const rows = await this.database.query<
      Array<{ result: Record<string, unknown> }>
    >(
      'SELECT public.kleva_platform_admin_packages($1,$2,$3,$4,$5,$6) AS result',
      [principal.sessionDigest, search, status, channel, page, pageSize],
    );
    return rows[0]?.result ?? { items: [], page, pageSize, total: 0 };
  }

  async packageDetail(principal: PlatformAdminPrincipal, packageId: string) {
    if (!uuidPattern.test(packageId))
      throw new BadRequestException('Invalid package id.');
    if (!principal.permissions.includes('platform.package.read'))
      throw new UnauthorizedException();
    const rows = await this.database.query<
      Array<{ result: Record<string, unknown> }>
    >(
      'SELECT public.kleva_platform_admin_package_detail($1,$2::uuid) AS result',
      [principal.sessionDigest, packageId],
    );
    return rows[0]?.result ?? {};
  }

  async packageVersions(principal: PlatformAdminPrincipal, packageId: string) {
    const detail = await this.packageDetail(principal, packageId);
    return Array.isArray(detail.versions) ? (detail.versions as unknown[]) : [];
  }

  async packageAudit(principal: PlatformAdminPrincipal, packageId: string) {
    if (!uuidPattern.test(packageId))
      throw new BadRequestException('Invalid package id.');
    if (!principal.permissions.includes('platform.package.read'))
      throw new UnauthorizedException();
    const rows = await this.database.query<Array<{ result: unknown[] }>>(
      'SELECT public.kleva_platform_admin_package_audit($1,$2::uuid) AS result',
      [principal.sessionDigest, packageId],
    );
    return rows[0]?.result ?? [];
  }

  private normalizePackageTerms(value: unknown): PackageTerms {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new BadRequestException('A package object is required.');
    const input = value as Record<string, unknown>;
    const allowed = new Set([
      'packageKey',
      'name',
      'description',
      'price',
      'billingPeriod',
      'pilotDays',
      'channels',
      'allowances',
      'perRequestAiTokens',
      'supportCoverage',
    ]);
    if (Object.keys(input).some((key) => !allowed.has(key)))
      throw new BadRequestException(
        'Package terms contain unsupported fields.',
      );
    const integer = (field: unknown, min: number, max: number) =>
      typeof field === 'number' &&
      Number.isInteger(field) &&
      field >= min &&
      field <= max;
    if (
      typeof input.name !== 'string' ||
      !input.name.trim() ||
      input.name.trim().length > 120 ||
      typeof input.description !== 'string' ||
      input.description.length > 2000 ||
      typeof input.price !== 'string' ||
      !moneyPattern.test(input.price) ||
      !['PILOT', 'MONTHLY'].includes(String(input.billingPeriod)) ||
      !integer(input.pilotDays, 1, 365) ||
      !Array.isArray(input.channels) ||
      !input.channels.length ||
      input.channels.some(
        (channel) => !['WEBSITE', 'WHATSAPP'].includes(String(channel)),
      ) ||
      new Set(input.channels).size !== input.channels.length ||
      !integer(input.perRequestAiTokens, 0, 2_147_483_647) ||
      !input.allowances ||
      typeof input.allowances !== 'object' ||
      Array.isArray(input.allowances) ||
      !input.supportCoverage ||
      typeof input.supportCoverage !== 'object' ||
      Array.isArray(input.supportCoverage)
    )
      throw new BadRequestException('Package terms are invalid.');
    const allowance = input.allowances as Record<string, unknown>;
    if (
      Object.keys(allowance).some(
        (key) =>
          ![
            'aiInputTokens',
            'aiOutputTokens',
            'embeddingTokens',
            'whatsappOutbound',
          ].includes(key),
      )
    )
      throw new BadRequestException(
        'Usage allowances contain unsupported fields.',
      );
    for (const key of ['aiInputTokens', 'aiOutputTokens', 'embeddingTokens'])
      if (!integer(allowance[key], 0, 2_147_483_647))
        throw new BadRequestException(
          'Usage allowances must be non-negative whole numbers.',
        );
    if (
      allowance.whatsappOutbound !== undefined &&
      !integer(allowance.whatsappOutbound, 0, 2_147_483_647)
    )
      throw new BadRequestException('WhatsApp allowance is invalid.');
    if (
      !input.channels.includes('WHATSAPP') &&
      allowance.whatsappOutbound !== undefined &&
      allowance.whatsappOutbound !== 0
    )
      throw new BadRequestException(
        'Website-only packages cannot include a WhatsApp message allowance.',
      );
    if (
      Object.keys(input.supportCoverage).length > 20 ||
      JSON.stringify(input.supportCoverage).length > 4000
    )
      throw new BadRequestException('Support coverage is too large.');
    return {
      name: input.name.trim(),
      description: input.description,
      price: input.price,
      billingPeriod: input.billingPeriod as PackageTerms['billingPeriod'],
      pilotDays: input.pilotDays as number,
      channels: input.channels as PackageTerms['channels'],
      allowances: {
        aiInputTokens: allowance.aiInputTokens as number,
        aiOutputTokens: allowance.aiOutputTokens as number,
        embeddingTokens: allowance.embeddingTokens as number,
        whatsappOutbound:
          (allowance.whatsappOutbound as number | undefined) ?? 0,
      },
      perRequestAiTokens: input.perRequestAiTokens as number,
      supportCoverage: input.supportCoverage as Record<string, unknown>,
    };
  }

  private async packageMutation(
    principal: PlatformAdminPrincipal,
    action: string,
    requestId: string,
    payload: Record<string, unknown>,
    approvalProof?: string,
  ) {
    if (!this.packageFeatureEnabled('PLATFORM_ADMIN_PACKAGE_WRITES_ENABLED'))
      throw new ServiceUnavailableException(
        'Package administration is not enabled.',
      );
    if (!uuidV4Pattern.test(requestId))
      throw new BadRequestException(
        'Idempotency-Key must be a version 4 UUID.',
      );
    const canonical = JSON.stringify(payload);
    const fingerprint = digest(canonical);
    try {
      const rows = await this.database.query<
        Array<{ result: Record<string, unknown> }>
      >(
        'SELECT public.kleva_platform_admin_package_mutate($1,$2,$3::uuid,$4,$5::jsonb,$6) AS result',
        [
          principal.sessionDigest,
          action,
          requestId,
          fingerprint,
          canonical,
          approvalProof && opaquePattern.test(approvalProof)
            ? digest(approvalProof)
            : null,
        ],
      );
      return rows[0]?.result;
    } catch (error) {
      const code = databaseErrorCode(error);
      if (code === '23505')
        throw new ConflictException(
          'This request conflicts with an existing package operation.',
        );
      if (code === 'P0002')
        throw new NotFoundException('Package or version was not found.');
      if (code.startsWith('22'))
        throw new BadRequestException('Package terms or state are invalid.');
      if (code === '42501') throw new UnauthorizedException();
      throw new ServiceUnavailableException(
        'Package operation could not be completed.',
      );
    }
  }

  async createPackage(
    principal: PlatformAdminPrincipal,
    requestId: string,
    value: unknown,
  ) {
    if (!principal.permissions.includes('platform.package.create'))
      throw new UnauthorizedException();
    const input =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    const packageKey = input.packageKey;
    if (
      typeof packageKey !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]{1,79}$/.test(packageKey)
    )
      throw new BadRequestException('Package key is invalid.');
    const terms = this.normalizePackageTerms(input);
    return this.packageMutation(principal, 'PACKAGE_CREATE', requestId, {
      packageKey,
      ...terms,
    });
  }

  async createPackageVersion(
    principal: PlatformAdminPrincipal,
    packageId: string,
    requestId: string,
    value: unknown,
  ) {
    if (!principal.permissions.includes('platform.package.version.create'))
      throw new UnauthorizedException();
    if (!uuidPattern.test(packageId))
      throw new BadRequestException('Invalid package id.');
    const terms = this.normalizePackageTerms(value);
    return this.packageMutation(
      principal,
      'PACKAGE_VERSION_CREATE',
      requestId,
      { packageId, ...terms },
    );
  }

  async approvePackageVersion(
    principal: PlatformAdminPrincipal,
    packageId: string,
    versionId: string,
    requestId: string,
    approvalProof: string,
  ) {
    if (!principal.permissions.includes('platform.package.approve'))
      throw new UnauthorizedException();
    if (!uuidPattern.test(packageId) || !uuidPattern.test(versionId))
      throw new BadRequestException('Invalid package or version id.');
    if (!platformAdminPackageFeatures().approvalEnabled)
      throw new ServiceUnavailableException(
        'Browser package approval is disabled until recent authentication is configured.',
      );
    return this.packageMutation(
      principal,
      'PACKAGE_APPROVE',
      requestId,
      {
        packageId,
        versionId,
        price: '0',
      },
      approvalProof,
    );
  }

  private invoicePermission(
    principal: PlatformAdminPrincipal,
    permission: string,
  ) {
    if (!principal.permissions.includes(permission))
      throw new UnauthorizedException();
  }

  private invoiceFeatureEnabled(
    feature: keyof ReturnType<typeof platformAdminInvoiceFeatures>,
  ) {
    if (!platformAdminInvoiceFeatures()[feature])
      throw new ServiceUnavailableException(
        'This invoice administration feature is not enabled.',
      );
  }

  private invoiceDate(value: string | undefined, label: string) {
    if (value === undefined || value === '') return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
      throw new BadRequestException(`${label} must be an ISO calendar date.`);
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== value
    )
      throw new BadRequestException(`${label} must be an ISO calendar date.`);
    return value;
  }

  private async invoiceDatabaseCall<T>(
    action: string,
    query: () => Promise<T>,
  ): Promise<T> {
    try {
      return await query();
    } catch (error) {
      const code = databaseErrorCode(error);
      this.logger.warn({
        event: 'platform_admin.invoice_operation_failed',
        action,
        code: code || undefined,
      });
      if (code === '42501') throw new UnauthorizedException();
      if (code === 'P0002')
        throw new NotFoundException('Invoice was not found.');
      if (code === '23505')
        throw new ConflictException(
          'This invoice request conflicts with an existing record.',
        );
      if (code === '40001')
        throw new ConflictException(
          'The invoice changed. Refresh it and try again.',
        );
      if (code.startsWith('22'))
        throw new BadRequestException('Invoice values or state are invalid.');
      throw new ServiceUnavailableException(
        'Invoice administration is temporarily unavailable.',
      );
    }
  }

  async invoices(
    principal: PlatformAdminPrincipal,
    query: Record<string, string | undefined>,
  ) {
    this.invoicePermission(principal, 'platform.invoice.read');
    this.invoiceFeatureEnabled('readEnabled');
    const status = query.status ?? 'ALL';
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 25);
    const search = query.search?.trim() || null;
    const from = this.invoiceDate(query.from, 'Start date');
    const to = this.invoiceDate(query.to, 'End date');
    const overdueOnly = query.overdue === 'true';
    if (
      (search && search.length > 120) ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > 10_000 ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100 ||
      ![
        'ALL',
        'DRAFT',
        'ISSUED',
        'PARTIALLY_PAID',
        'PAID',
        'OVERDUE',
        'VOID',
      ].includes(status) ||
      (query.overdue !== undefined &&
        !['true', 'false'].includes(query.overdue)) ||
      (from && to && from > to)
    )
      throw new BadRequestException('Invoice filters are invalid.');
    return this.invoiceDatabaseCall('list', async () => {
      const rows = await this.database.query<
        Array<{ result: Record<string, unknown> }>
      >(
        'SELECT public.kleva_platform_admin_invoices($1,$2,$3,$4::date,$5::date,$6,$7,$8) AS result',
        [
          principal.sessionDigest,
          search,
          status,
          from,
          to,
          overdueOnly,
          page,
          pageSize,
        ],
      );
      const result = rows[0]?.result ?? {
        items: [],
        total: 0,
        page,
        pageSize,
      };
      if (
        !platformAdminInvoiceFeatures().paymentReadEnabled ||
        !principal.permissions.includes('platform.payment.read')
      ) {
        result.paymentAmountsVisible = false;
        result.items = (result.items as Array<Record<string, unknown>>).map(
          (item) => {
            const visible = { ...item };
            delete visible.paid_amount;
            delete visible.outstanding_amount;
            return visible;
          },
        );
      }
      return result;
    });
  }

  async invoiceEnrollments(
    principal: PlatformAdminPrincipal,
    searchValue?: string,
  ) {
    this.invoicePermission(principal, 'platform.invoice.create');
    this.invoiceFeatureEnabled('createEnabled');
    const search = searchValue?.trim() || null;
    if (search && search.length > 120)
      throw new BadRequestException('Search text is too long.');
    return this.invoiceDatabaseCall('eligible_enrollments', async () => {
      const rows = await this.database.query<Array<{ result: unknown[] }>>(
        'SELECT public.kleva_platform_admin_invoice_enrollments($1,$2) AS result',
        [principal.sessionDigest, search],
      );
      return rows[0]?.result ?? [];
    });
  }

  async invoiceDetail(principal: PlatformAdminPrincipal, invoiceId: string) {
    this.invoicePermission(principal, 'platform.invoice.read');
    this.invoiceFeatureEnabled('readEnabled');
    if (!uuidPattern.test(invoiceId))
      throw new BadRequestException('Invalid invoice id.');
    return this.invoiceDatabaseCall('detail', async () => {
      const rows = await this.database.query<
        Array<{ result: Record<string, unknown> }>
      >(
        'SELECT public.kleva_platform_admin_invoice_detail($1,$2::uuid) AS result',
        [principal.sessionDigest, invoiceId],
      );
      if (!rows[0]?.result)
        throw new NotFoundException('Invoice was not found.');
      const result = rows[0].result;
      if (
        !platformAdminInvoiceFeatures().paymentReadEnabled ||
        !principal.permissions.includes('platform.payment.read')
      ) {
        delete result.paidAmount;
        delete result.outstandingAmount;
        result.payments = null;
      }
      return result;
    });
  }

  async invoicePayments(principal: PlatformAdminPrincipal, invoiceId: string) {
    this.invoicePermission(principal, 'platform.invoice.read');
    this.invoicePermission(principal, 'platform.payment.read');
    this.invoiceFeatureEnabled('readEnabled');
    this.invoiceFeatureEnabled('paymentReadEnabled');
    if (!uuidPattern.test(invoiceId))
      throw new BadRequestException('Invalid invoice id.');
    return this.invoiceDatabaseCall('payments', async () => {
      const rows = await this.database.query<Array<{ result: unknown[] }>>(
        'SELECT public.kleva_platform_admin_invoice_payments($1,$2::uuid) AS result',
        [principal.sessionDigest, invoiceId],
      );
      return rows[0]?.result ?? [];
    });
  }

  async invoicePaymentIntents(
    principal: PlatformAdminPrincipal,
    invoiceId: string,
  ) {
    this.invoicePermission(principal, 'platform.invoice.read');
    this.invoicePermission(principal, 'platform.billing.reconciliation.read');
    this.invoiceFeatureEnabled('readEnabled');
    this.invoiceFeatureEnabled('reconciliationReadEnabled');
    if (!uuidPattern.test(invoiceId))
      throw new BadRequestException('Invalid invoice id.');
    return this.invoiceDatabaseCall('payment_intents', async () => {
      const rows = await this.database.query<Array<{ result: unknown[] }>>(
        'SELECT public.kleva_platform_admin_invoice_payment_intents($1,$2::uuid) AS result',
        [principal.sessionDigest, invoiceId],
      );
      return rows[0]?.result ?? [];
    });
  }

  async financeOverview(
    principal: PlatformAdminPrincipal,
    query: Record<string, string | undefined>,
  ) {
    this.invoicePermission(principal, 'platform.finance.read');
    this.invoiceFeatureEnabled('financeReadEnabled');
    const from = this.invoiceDate(query.from, 'Start date');
    const to = this.invoiceDate(query.to, 'End date');
    if (
      (from && to && from > to) ||
      (to && to > new Date().toISOString().slice(0, 10))
    )
      throw new BadRequestException('Finance date range is invalid.');
    return this.invoiceDatabaseCall('finance_overview', async () => {
      const rows = await this.database.query<
        Array<{ result: Record<string, unknown> }>
      >(
        'SELECT public.kleva_platform_admin_finance_overview($1,$2::date,$3::date) AS result',
        [principal.sessionDigest, from, to],
      );
      return rows[0]?.result ?? {};
    });
  }

  async createInvoice(
    principal: PlatformAdminPrincipal,
    requestId: string,
    value: unknown,
  ) {
    this.invoicePermission(principal, 'platform.invoice.create');
    this.invoiceFeatureEnabled('createEnabled');
    if (!uuidV4Pattern.test(requestId))
      throw new BadRequestException(
        'Idempotency-Key must be a version 4 UUID.',
      );
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new BadRequestException('Invoice details are required.');
    const input = value as Record<string, unknown>;
    const expected = ['enrollmentId', 'reference', 'dueAt', 'description'];
    if (
      Object.keys(input).length !== expected.length ||
      Object.keys(input).some((key) => !expected.includes(key))
    )
      throw new BadRequestException(
        'Invoice details contain unsupported fields.',
      );
    if (
      typeof input.enrollmentId !== 'string' ||
      !uuidPattern.test(input.enrollmentId)
    )
      throw new BadRequestException('Select an eligible commercial agreement.');
    if (
      typeof input.reference !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]{2,79}$/.test(input.reference.trim())
    )
      throw new BadRequestException('Invoice reference is invalid.');
    if (
      typeof input.dueAt !== 'string' ||
      !/(?:Z|[+-]\d{2}:\d{2})$/i.test(input.dueAt) ||
      !Number.isFinite(Date.parse(input.dueAt)) ||
      Date.parse(input.dueAt) <= Date.now()
    )
      throw new BadRequestException(
        'Due date must be a future ISO timestamp with a timezone.',
      );
    if (
      typeof input.description !== 'string' ||
      !input.description.trim() ||
      input.description.trim().length > 1000
    )
      throw new BadRequestException('Invoice description is invalid.');
    const payload = {
      enrollmentId: input.enrollmentId,
      reference: input.reference.trim(),
      dueAt: new Date(input.dueAt).toISOString(),
      description: input.description.trim(),
    };
    const canonical = JSON.stringify(payload);
    return this.invoiceMutation(
      principal,
      'COMMERCIAL_INVOICE_CREATE',
      requestId,
      payload,
      canonical,
    );
  }

  private async invoiceMutation(
    principal: PlatformAdminPrincipal,
    action: 'COMMERCIAL_INVOICE_CREATE' | 'COMMERCIAL_INVOICE_ISSUE',
    requestId: string,
    payload: Record<string, unknown>,
    canonical: string,
    proof?: string,
  ) {
    try {
      const rows = await this.database.query<
        Array<{ result: Record<string, unknown> }>
      >(
        'SELECT public.kleva_platform_admin_invoice_mutate($1,$2,$3::uuid,$4,$5::jsonb,$6) AS result',
        [
          principal.sessionDigest,
          action,
          requestId,
          digest(canonical),
          canonical,
          proof && opaquePattern.test(proof) ? digest(proof) : null,
        ],
      );
      return rows[0]?.result;
    } catch (error) {
      const code = databaseErrorCode(error);
      this.logger.warn({
        event: 'platform_admin.invoice_mutation_failed',
        action,
        code: code || undefined,
      });
      if (code === '23505')
        throw new ConflictException(
          'This request conflicts with an existing invoice operation.',
        );
      if (code === 'P0002')
        throw new NotFoundException(
          'Invoice or commercial agreement was not found.',
        );
      if (code === '40001')
        throw new ConflictException(
          'The invoice changed. Refresh it and try again.',
        );
      if (code === '42501') throw new UnauthorizedException();
      if (code.startsWith('22'))
        throw new BadRequestException('Invoice values or state are invalid.');
      throw new ServiceUnavailableException(
        'Invoice administration is temporarily unavailable.',
      );
    }
  }

  async startInvoiceIssueReauth(
    principal: PlatformAdminPrincipal,
    invoiceId: string,
  ) {
    this.invoicePermission(principal, 'platform.invoice.issue');
    this.invoiceFeatureEnabled('issueEnabled');
    if (!uuidPattern.test(invoiceId))
      throw new BadRequestException('Invalid invoice id.');
    const config = this.config();
    const contextRows = await this.invoiceDatabaseCall(
      'issue_context',
      async () =>
        this.database.query<Array<{ result: Record<string, unknown> }>>(
          'SELECT public.kleva_platform_admin_invoice_issue_context($1,$2::uuid) AS result',
          [principal.sessionDigest, invoiceId],
        ),
    );
    const snapshot = contextRows[0]?.result;
    if (!snapshot)
      throw new ConflictException(
        'This invoice is not a draft eligible for issue.',
      );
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
        { recentAuthentication: true },
      );
      await this.database.query(
        'SELECT public.kleva_platform_admin_invoice_reauth_start($1,$2,$3,$4,$5,$6::uuid,$7::jsonb)',
        [
          principal.sessionDigest,
          digest(state),
          digest(binding),
          nonce,
          verifier,
          invoiceId,
          JSON.stringify(snapshot),
        ],
      );
      return { authorizationUrl: authorization.href, binding, config };
    } catch (error) {
      this.logger.warn({
        event: 'platform_admin.invoice_reauthentication_start_failed',
        category:
          error instanceof OidcStageFailure
            ? error.category
            : 'ATTEMPT_PERSIST_FAILED',
        code: databaseErrorCode(error) || undefined,
      });
      throw new ServiceUnavailableException(
        'Recent authentication is unavailable.',
      );
    }
  }

  async issueInvoice(
    principal: PlatformAdminPrincipal,
    invoiceId: string,
    requestId: string,
    proof: string | undefined,
    value: unknown,
  ) {
    this.invoicePermission(principal, 'platform.invoice.issue');
    this.invoiceFeatureEnabled('issueEnabled');
    if (!uuidPattern.test(invoiceId) || !uuidV4Pattern.test(requestId))
      throw new BadRequestException(
        'Invoice id or idempotency key is invalid.',
      );
    if (proof !== undefined && !opaquePattern.test(proof))
      throw new UnauthorizedException('Recent authentication is invalid.');
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new BadRequestException(
        'The reviewed invoice snapshot is required.',
      );
    const input = value as Record<string, unknown>;
    if (
      Object.keys(input).length !== 2 ||
      input.invoiceId !== invoiceId ||
      !input.snapshot ||
      typeof input.snapshot !== 'object' ||
      Array.isArray(input.snapshot)
    )
      throw new BadRequestException(
        'The reviewed invoice snapshot is invalid.',
      );
    const payload = {
      invoiceId,
      snapshot: input.snapshot as Record<string, unknown>,
    };
    const canonical = JSON.stringify(payload);
    return this.invoiceMutation(
      principal,
      'COMMERCIAL_INVOICE_ISSUE',
      requestId,
      payload,
      canonical,
      proof,
    );
  }
}
