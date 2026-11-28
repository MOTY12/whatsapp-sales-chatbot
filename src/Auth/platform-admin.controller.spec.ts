import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import {
  PlatformAdminCsrfGuard,
  type PlatformAdminRequest,
} from './platform-admin.controller';

describe('PlatformAdminCsrfGuard', () => {
  const original = {
    publicOrigin: process.env.PLATFORM_ADMIN_PUBLIC_ORIGIN,
    redirectUri: process.env.PLATFORM_ADMIN_REDIRECT_URI,
    allowedOrigins: process.env.PLATFORM_ADMIN_ALLOWED_ORIGINS,
  };

  afterEach(() => {
    for (const [key, value] of Object.entries({
      PLATFORM_ADMIN_PUBLIC_ORIGIN: original.publicOrigin,
      PLATFORM_ADMIN_REDIRECT_URI: original.redirectUri,
      PLATFORM_ADMIN_ALLOWED_ORIGINS: original.allowedOrigins,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function context(request: Partial<PlatformAdminRequest>) {
    return {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  }

  function configure() {
    process.env.PLATFORM_ADMIN_PUBLIC_ORIGIN = 'http://localhost:3004';
    process.env.PLATFORM_ADMIN_REDIRECT_URI =
      'http://localhost:3004/platform/admin/auth/callback';
    process.env.PLATFORM_ADMIN_ALLOWED_ORIGINS = '';
  }

  it('rejects cookie-only CSRF proof even when the origin is allowed', async () => {
    configure();
    const csrfValid = jest.fn().mockResolvedValue(true);
    const guard = new PlatformAdminCsrfGuard({ csrfValid } as never);
    const request = {
      platformAdmin: { id: 'op' },
      get: (name: string) =>
        name === 'origin' ? 'http://localhost:3004' : undefined,
      headers: {
        cookie:
          'kleva_platform_admin_csrf=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      },
    } as unknown as PlatformAdminRequest;

    await expect(guard.canActivate(context(request))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(csrfValid).not.toHaveBeenCalled();
  });

  it('validates the explicit header against the active session', async () => {
    configure();
    const proof = 'A'.repeat(43);
    const csrfValid = jest.fn().mockResolvedValue(true);
    const guard = new PlatformAdminCsrfGuard({ csrfValid } as never);
    const principal = { id: 'op', sessionDigest: 'session-digest' };
    const request = {
      platformAdmin: principal,
      get: (name: string) =>
        name === 'origin'
          ? 'http://localhost:3004'
          : name === 'x-csrf-token'
            ? proof
            : undefined,
    } as unknown as PlatformAdminRequest;

    await expect(guard.canActivate(context(request))).resolves.toBe(true);
    expect(csrfValid).toHaveBeenCalledWith(principal, proof);
  });
});
