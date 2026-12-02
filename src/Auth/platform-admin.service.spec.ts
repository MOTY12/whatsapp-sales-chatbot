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

  it('rejects invalid invoice filters before a database read', async () => {
    const prior = process.env.PLATFORM_ADMIN_INVOICE_READ_ENABLED;
    process.env.PLATFORM_ADMIN_INVOICE_READ_ENABLED = 'true';
    try {
      await expect(
        service.invoices(
          {
            id: 'operator-id',
            email: null,
            displayName: 'Auditor',
            preset: 'PLATFORM_ADMIN',
            permissions: ['platform.invoice.read'],
            expiresAt: new Date().toISOString(),
            sessionDigest: 'digest',
          },
          { status: 'SETTLED' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(query).not.toHaveBeenCalled();
    } finally {
      if (prior === undefined)
        delete process.env.PLATFORM_ADMIN_INVOICE_READ_ENABLED;
      else process.env.PLATFORM_ADMIN_INVOICE_READ_ENABLED = prior;
    }
  });

  it('creates invoices only from validated agreement details, never a client amount', async () => {
    const prior = process.env.PLATFORM_ADMIN_INVOICE_CREATE_ENABLED;
    process.env.PLATFORM_ADMIN_INVOICE_CREATE_ENABLED = 'true';
    query.mockResolvedValue([
      {
        result: {
          invoiceId: 'a0000000-0000-4000-8000-000000000001',
          status: 'DRAFT',
        },
      },
    ]);
    try {
      const payload = {
        enrollmentId: 'b0000000-0000-4000-8000-000000000001',
        reference: 'INV-100',
        dueAt: new Date(Date.now() + 86_400_000).toISOString(),
        description: 'Pilot service invoice',
      };
      await service.createInvoice(
        {
          id: 'operator-id',
          email: null,
          displayName: 'Billing operator',
          preset: 'PLATFORM_ADMIN',
          permissions: ['platform.invoice.create'],
          expiresAt: new Date().toISOString(),
          sessionDigest: 'digest',
        },
        'c0000000-0000-4000-8000-000000000001',
        payload,
      );
      const calls = query.mock.calls as unknown as Array<[string, unknown[]]>;
      const args = calls[0][1];
      expect(args[1]).toBe('COMMERCIAL_INVOICE_CREATE');
      expect(JSON.parse(String(args[4]))).toEqual(payload);
      expect(JSON.parse(String(args[4]))).not.toHaveProperty('amount');
    } finally {
      if (prior === undefined)
        delete process.env.PLATFORM_ADMIN_INVOICE_CREATE_ENABLED;
      else process.env.PLATFORM_ADMIN_INVOICE_CREATE_ENABLED = prior;
    }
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
