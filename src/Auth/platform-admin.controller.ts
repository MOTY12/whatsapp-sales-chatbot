import {
  Controller,
  Body,
  ForbiddenException,
  Get,
  Headers,
  Header,
  Injectable,
  CanActivate,
  ExecutionContext,
  Post,
  Param,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  platformAdminConfig,
  platformAdminInvoiceFeatures,
  platformAdminPackageFeatures,
} from '../config/env';
import { cookie } from './auth.guards';
import {
  PlatformAdminService,
  type PlatformAdminPrincipal,
} from './platform-admin.service';

export interface PlatformAdminRequest extends Request {
  platformAdmin?: PlatformAdminPrincipal;
}

function platformCookieNames(secure: boolean) {
  const prefix = secure ? '__Host-' : '';
  return {
    binding: `${prefix}kleva_platform_admin_binding`,
    session: `${prefix}kleva_platform_admin_session`,
    csrf: `${prefix}kleva_platform_admin_csrf`,
    approval: `${prefix}kleva_platform_admin_approval`,
  };
}

@Injectable()
export class PlatformAdminSessionGuard implements CanActivate {
  constructor(private readonly platform: PlatformAdminService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<PlatformAdminRequest>();
    const config = platformAdminConfig();
    if (!config) throw new UnauthorizedException();
    const names = platformCookieNames(config.secureCookies);
    request.platformAdmin = await this.platform.authenticate(
      cookie(request, names.session),
    );
    return true;
  }
}

@Injectable()
export class PlatformAdminCsrfGuard implements CanActivate {
  constructor(private readonly platform: PlatformAdminService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<PlatformAdminRequest>();
    const config = platformAdminConfig();
    const origin = request.get('origin') ?? '';
    // The proof must be explicitly attached by the caller. Falling back to a
    // cookie turns this into a cookie-only check and defeats CSRF protection.
    const csrf = request.get('x-csrf-token');
    if (
      !config?.allowedOrigins.includes(origin) ||
      !csrf ||
      !request.platformAdmin ||
      !(await this.platform.csrfValid(request.platformAdmin, csrf))
    ) {
      throw new ForbiddenException('Invalid platform-admin CSRF proof.');
    }
    return true;
  }
}

function adminPrincipal(request: PlatformAdminRequest) {
  if (!request.platformAdmin) throw new UnauthorizedException();
  return request.platformAdmin;
}

@Controller('platform/admin')
export class PlatformAdminController {
  constructor(private readonly platform: PlatformAdminService) {}

  @Get('auth/login')
  @Header('Cache-Control', 'no-store')
  async login(@Res() response: Response) {
    const { url, binding, config } = await this.platform.startLogin();
    const names = platformCookieNames(config.secureCookies);
    response.cookie(names.binding, binding, {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: 'lax',
      path: '/',
      maxAge: 10 * 60 * 1000,
    });
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.redirect(302, url);
  }

  @Get('auth/callback')
  @Header('Cache-Control', 'no-store')
  async callback(@Req() request: Request, @Res() response: Response) {
    const config = platformAdminConfig();
    if (!config) throw new UnauthorizedException();
    const names = platformCookieNames(config.secureCookies);
    const query = request.originalUrl.includes('?')
      ? request.originalUrl.slice(request.originalUrl.indexOf('?') + 1)
      : '';
    try {
      const result = await this.platform.finishLogin(
        query,
        cookie(request, names.binding),
      );
      response.clearCookie(names.binding, {
        path: '/',
        secure: config.secureCookies,
        sameSite: 'lax',
      });
      if (result.kind === 'approval') {
        response.cookie(names.approval, result.proof, {
          httpOnly: true,
          secure: config.secureCookies,
          sameSite: 'strict',
          path: '/',
          maxAge: 2 * 60 * 1000,
        });
        response.setHeader('Referrer-Policy', 'no-referrer');
        response.redirect(
          303,
          new URL(
            `/admin/packages/${result.packageId}?approval=ready`,
            config.publicOrigin,
          ).href,
        );
        return;
      }
      if (result.kind === 'invoice_issue') {
        response.cookie(names.approval, result.proof, {
          httpOnly: true,
          secure: config.secureCookies,
          sameSite: 'strict',
          path: '/',
          maxAge: 2 * 60 * 1000,
        });
        response.setHeader('Referrer-Policy', 'no-referrer');
        response.redirect(
          303,
          new URL(
            `/admin/invoices/${result.invoiceId}?issue=ready`,
            config.publicOrigin,
          ).href,
        );
        return;
      }
      const options = {
        httpOnly: true,
        secure: config.secureCookies,
        sameSite: 'lax' as const,
        path: '/',
        maxAge: 8 * 60 * 60 * 1000,
      };
      response.cookie(names.session, result.session, options);
      // The browser must read this value and send it in X-CSRF-Token. It is
      // not an authentication credential; the session cookie remains HttpOnly.
      response.cookie(names.csrf, result.csrf, { ...options, httpOnly: false });
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.redirect(303, new URL('/admin', config.publicOrigin).href);
    } catch (error) {
      response.clearCookie(names.binding, {
        path: '/',
        secure: config.secureCookies,
        sameSite: 'lax',
      });
      if (error instanceof UnauthorizedException) {
        response.redirect(
          303,
          new URL('/?error=not_provisioned', config.publicOrigin).href,
        );
        return;
      }
      response.redirect(
        303,
        new URL('/?error=sign_in', config.publicOrigin).href,
      );
    }
  }

  @Post('auth/logout')
  @UseGuards(PlatformAdminSessionGuard, PlatformAdminCsrfGuard)
  @Header('Cache-Control', 'no-store')
  async logout(
    @Req() request: PlatformAdminRequest,
    @Res() response: Response,
  ) {
    const config = platformAdminConfig();
    if (!config) throw new UnauthorizedException();
    const names = platformCookieNames(config.secureCookies);
    const csrf = request.get('x-csrf-token') ?? '';
    await this.platform.logout(adminPrincipal(request), csrf);
    const options = {
      path: '/',
      secure: config.secureCookies,
      sameSite: 'lax' as const,
    };
    response.clearCookie(names.session, options);
    response.clearCookie(names.csrf, options);
    response.status(204).end();
  }

  @Get('me')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  me(@Req() request: PlatformAdminRequest) {
    const principal = adminPrincipal(request);
    return {
      id: principal.id,
      email: principal.email,
      displayName: principal.displayName,
      preset: principal.preset,
      permissions: principal.permissions,
      expiresAt: principal.expiresAt,
      packageWritesEnabled: platformAdminPackageFeatures().writesEnabled,
      packageApprovalEnabled: platformAdminPackageFeatures().approvalEnabled,
      invoiceReadEnabled: platformAdminInvoiceFeatures().readEnabled,
      invoiceCreateEnabled: platformAdminInvoiceFeatures().createEnabled,
      invoiceIssueEnabled: platformAdminInvoiceFeatures().issueEnabled,
      paymentReadEnabled: platformAdminInvoiceFeatures().paymentReadEnabled,
      financeReadEnabled: platformAdminInvoiceFeatures().financeReadEnabled,
      reconciliationReadEnabled:
        platformAdminInvoiceFeatures().reconciliationReadEnabled,
    };
  }

  @Get('overview')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  overview(@Req() request: PlatformAdminRequest) {
    return this.platform.overview(adminPrincipal(request));
  }

  @Get('businesses')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  businesses(
    @Req() request: PlatformAdminRequest,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.platform.businesses(adminPrincipal(request), query);
  }

  @Get('packages')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  packages(
    @Req() request: PlatformAdminRequest,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.platform.packages(adminPrincipal(request), query);
  }

  @Get('packages/:packageId')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  packageDetail(
    @Req() request: PlatformAdminRequest,
    @Param('packageId') packageId: string,
  ) {
    return this.platform.packageDetail(adminPrincipal(request), packageId);
  }

  @Get('packages/:packageId/versions')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  packageVersions(
    @Req() request: PlatformAdminRequest,
    @Param('packageId') packageId: string,
  ) {
    return this.platform.packageVersions(adminPrincipal(request), packageId);
  }

  @Get('packages/:packageId/audit')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  packageAudit(
    @Req() request: PlatformAdminRequest,
    @Param('packageId') packageId: string,
  ) {
    return this.platform.packageAudit(adminPrincipal(request), packageId);
  }

  @Post('packages')
  @UseGuards(PlatformAdminSessionGuard, PlatformAdminCsrfGuard)
  @Header('Cache-Control', 'no-store')
  createPackage(
    @Req() request: PlatformAdminRequest,
    @Headers('idempotency-key') requestId: string,
    @Body() body: unknown,
  ) {
    return this.platform.createPackage(
      adminPrincipal(request),
      requestId,
      body,
    );
  }

  @Post('packages/:packageId/versions')
  @UseGuards(PlatformAdminSessionGuard, PlatformAdminCsrfGuard)
  @Header('Cache-Control', 'no-store')
  createPackageVersion(
    @Req() request: PlatformAdminRequest,
    @Param('packageId') packageId: string,
    @Headers('idempotency-key') requestId: string,
    @Body() body: unknown,
  ) {
    return this.platform.createPackageVersion(
      adminPrincipal(request),
      packageId,
      requestId,
      body,
    );
  }

  @Post('packages/:packageId/versions/:versionId/approve')
  @UseGuards(PlatformAdminSessionGuard, PlatformAdminCsrfGuard)
  @Header('Cache-Control', 'no-store')
  approvePackageVersion(
    @Req() request: PlatformAdminRequest,
    @Param('packageId') packageId: string,
    @Param('versionId') versionId: string,
    @Headers('idempotency-key') requestId: string,
    @Headers('x-approval-proof') approvalProof: string,
  ) {
    return this.platform.approvePackageVersion(
      adminPrincipal(request),
      packageId,
      versionId,
      requestId,
      approvalProof,
    );
  }

  @Post('packages/:packageId/versions/:versionId/approval/reauth')
  @UseGuards(PlatformAdminSessionGuard, PlatformAdminCsrfGuard)
  @Header('Cache-Control', 'no-store')
  async startPackageApprovalReauth(
    @Req() request: PlatformAdminRequest,
    @Param('packageId') packageId: string,
    @Param('versionId') versionId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.platform.startPackageApprovalReauth(
      adminPrincipal(request),
      packageId,
      versionId,
    );
    const names = platformCookieNames(result.config.secureCookies);
    response.cookie(names.binding, result.binding, {
      httpOnly: true,
      secure: result.config.secureCookies,
      sameSite: 'lax',
      path: '/',
      maxAge: 5 * 60 * 1000,
    });
    response.setHeader('Referrer-Policy', 'no-referrer');
    return { authorizationUrl: result.authorizationUrl };
  }

  @Get('finance/overview')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  financeOverview(
    @Req() request: PlatformAdminRequest,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.platform.financeOverview(adminPrincipal(request), query);
  }

  @Get('invoices/enrollments')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  invoiceEnrollments(
    @Req() request: PlatformAdminRequest,
    @Query('search') search?: string,
  ) {
    return this.platform.invoiceEnrollments(adminPrincipal(request), search);
  }

  @Get('invoices')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  invoices(
    @Req() request: PlatformAdminRequest,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.platform.invoices(adminPrincipal(request), query);
  }

  @Get('invoices/:invoiceId')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  invoiceDetail(
    @Req() request: PlatformAdminRequest,
    @Param('invoiceId') invoiceId: string,
  ) {
    return this.platform.invoiceDetail(adminPrincipal(request), invoiceId);
  }

  @Get('invoices/:invoiceId/payments')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  invoicePayments(
    @Req() request: PlatformAdminRequest,
    @Param('invoiceId') invoiceId: string,
  ) {
    return this.platform.invoicePayments(adminPrincipal(request), invoiceId);
  }

  @Get('invoices/:invoiceId/payment-intents')
  @UseGuards(PlatformAdminSessionGuard)
  @Header('Cache-Control', 'no-store')
  invoicePaymentIntents(
    @Req() request: PlatformAdminRequest,
    @Param('invoiceId') invoiceId: string,
  ) {
    return this.platform.invoicePaymentIntents(
      adminPrincipal(request),
      invoiceId,
    );
  }

  @Post('invoices')
  @UseGuards(PlatformAdminSessionGuard, PlatformAdminCsrfGuard)
  @Header('Cache-Control', 'no-store')
  createInvoice(
    @Req() request: PlatformAdminRequest,
    @Headers('idempotency-key') requestId: string,
    @Body() body: unknown,
  ) {
    return this.platform.createInvoice(
      adminPrincipal(request),
      requestId,
      body,
    );
  }

  @Post('invoices/:invoiceId/issue/reauth')
  @UseGuards(PlatformAdminSessionGuard, PlatformAdminCsrfGuard)
  @Header('Cache-Control', 'no-store')
  async startInvoiceIssueReauth(
    @Req() request: PlatformAdminRequest,
    @Param('invoiceId') invoiceId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.platform.startInvoiceIssueReauth(
      adminPrincipal(request),
      invoiceId,
    );
    const names = platformCookieNames(result.config.secureCookies);
    response.cookie(names.binding, result.binding, {
      httpOnly: true,
      secure: result.config.secureCookies,
      sameSite: 'lax',
      path: '/',
      maxAge: 5 * 60 * 1000,
    });
    response.setHeader('Referrer-Policy', 'no-referrer');
    return { authorizationUrl: result.authorizationUrl };
  }

  @Post('invoices/:invoiceId/issue')
  @UseGuards(PlatformAdminSessionGuard, PlatformAdminCsrfGuard)
  @Header('Cache-Control', 'no-store')
  issueInvoice(
    @Req() request: PlatformAdminRequest,
    @Param('invoiceId') invoiceId: string,
    @Headers('idempotency-key') requestId: string,
    @Headers('x-approval-proof') approvalProof: string,
    @Body() body: unknown,
  ) {
    return this.platform.issueInvoice(
      adminPrincipal(request),
      invoiceId,
      requestId,
      approvalProof,
      body,
    );
  }
}

export { platformCookieNames };
