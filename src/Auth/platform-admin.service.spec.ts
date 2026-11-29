import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { PlatformAdminService } from './platform-admin.service';

describe('PlatformAdminService', () => {
  const query = jest.fn();
  const service = new PlatformAdminService(
    { query } as unknown as DataSource,
    {} as never,
  );

  beforeEach(() => query.mockReset());

  it('enforces business-directory permission before querying PostgreSQL', async () => {
    await expect(
      service.businesses(
        {
          id: 'operator-id',
          email: null,
          displayName: 'Support',
          preset: 'SUPPORT_OPERATOR',
          permissions: [],
          expiresAt: new Date().toISOString(),
          sessionDigest: 'digest',
        },
        {},
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(query).not.toHaveBeenCalled();
  });

  it('bounds pagination and rejects unknown status filters', async () => {
    const principal = {
      id: 'operator-id',
      email: null,
      displayName: 'Auditor',
      preset: 'READ_ONLY_AUDITOR',
      permissions: ['platform.business.read'],
      expiresAt: new Date().toISOString(),
      sessionDigest: 'digest',
    };
    await expect(
      service.businesses(principal, { pageSize: '101' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.businesses(principal, { status: 'all' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('passes bounded, parameterized filters to the read function', async () => {
    query.mockResolvedValue([
      { result: { items: [], page: 2, pageSize: 20, total: 0 } },
    ]);
    const result = await service.businesses(
      {
        id: 'operator-id',
        email: null,
        displayName: 'Auditor',
        preset: 'READ_ONLY_AUDITOR',
        permissions: ['platform.business.read'],
        expiresAt: new Date().toISOString(),
        sessionDigest: 'digest',
      },
      { search: '  kleva  ', status: 'active', page: '2', pageSize: '20' },
    );
    expect(query).toHaveBeenCalledWith(
      'SELECT public.kleva_platform_admin_businesses($1,$2,$3,$4,$5) AS result',
      ['digest', 'kleva', 'active', 2, 20],
    );
    expect(result).toEqual({ items: [], page: 2, pageSize: 20, total: 0 });
  });

  it('requires UUIDv4 idempotency keys for package mutations', async () => {
    const prior = process.env.PLATFORM_ADMIN_PACKAGE_WRITES_ENABLED;
    process.env.PLATFORM_ADMIN_PACKAGE_WRITES_ENABLED = 'true';
    try {
      await expect(
        service.createPackage(
          {
            id: 'operator-id',
            email: null,
            displayName: 'Package Admin',
            preset: 'PLATFORM_ADMIN',
            permissions: ['platform.package.create'],
            expiresAt: new Date().toISOString(),
            sessionDigest: 'digest',
          },
          '123e4567-e89b-12d3-a456-426614174000',
          {
            packageKey: 'starter',
            name: 'Starter',
            description: '',
            price: '100.00',
            billingPeriod: 'MONTHLY',
            pilotDays: 30,
            channels: ['WEBSITE'],
            allowances: {
              aiInputTokens: 100,
              aiOutputTokens: 100,
              embeddingTokens: 100,
            },
            perRequestAiTokens: 10,
            supportCoverage: {},
          },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(query).not.toHaveBeenCalled();
    } finally {
      if (prior === undefined)
        delete process.env.PLATFORM_ADMIN_PACKAGE_WRITES_ENABLED;
      else process.env.PLATFORM_ADMIN_PACKAGE_WRITES_ENABLED = prior;
    }
  });
});
