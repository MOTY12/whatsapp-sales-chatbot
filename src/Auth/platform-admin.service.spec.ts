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
});
