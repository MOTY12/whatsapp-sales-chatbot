import {
  Controller,
  ForbiddenException,
  Get,
  Header,
  Injectable,
  CanActivate,
  ExecutionContext,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { platformAdminConfig } from '../config/env';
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
}

export { platformCookieNames };
