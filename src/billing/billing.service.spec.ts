import { createHmac } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { billingConfig } from '../config/env';
import type { MerchantPrincipal } from '../Auth/auth.service';
import type { MerchantAccess } from '../Auth/merchant-access.service';
import { BillingService, ngnToKobo } from './billing.service';
import type {
  CheckoutInput,
  PaymentProvider,
} from './providers/payment-provider.interface';
import { PaystackProvider } from './providers/paystack.provider';

describe('billing foundation', () => {
  const original = {
    enabled: process.env.BILLING_ENABLED,
    key: process.env.PAYSTACK_SECRET_KEY,
    callback: process.env.PAYSTACK_CALLBACK_URL,
    recurring: process.env.BILLING_RECURRING_ENABLED,
    topups: process.env.BILLING_TOPUPS_ENABLED,
    webhookSecrets: process.env.PAYSTACK_WEBHOOK_SECRETS,
  };

  afterAll(() => {
    for (const [key, value] of Object.entries({
      BILLING_ENABLED: original.enabled,
      PAYSTACK_SECRET_KEY: original.key,
      PAYSTACK_CALLBACK_URL: original.callback,
      BILLING_RECURRING_ENABLED: original.recurring,
      BILLING_TOPUPS_ENABLED: original.topups,
      PAYSTACK_WEBHOOK_SECRETS: original.webhookSecrets,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  beforeEach(() => {
    process.env.BILLING_ENABLED = 'true';
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_unitfixture';
    process.env.PAYSTACK_CALLBACK_URL =
      'http://localhost:3001/dashboard/commercial';
    process.env.BILLING_RECURRING_ENABLED = 'false';
    process.env.BILLING_TOPUPS_ENABLED = 'false';
    process.env.PAYSTACK_WEBHOOK_SECRETS = '';
  });

  it('converts NGN to kobo exactly and rejects malformed values', () => {
    expect(ngnToKobo('125.09')).toBe(12509);
    expect(ngnToKobo('0.01')).toBe(1);
    expect(() => ngnToKobo('1.009')).toThrow();
    expect(() => ngnToKobo('-1.00')).toThrow();
  });

  it('fails closed when recurring billing is requested before support exists', () => {
    expect(() =>
      billingConfig({
        ...process.env,
        NODE_ENV: 'test',
        BILLING_ENABLED: 'true',
        BILLING_RECURRING_ENABLED: 'true',
        PAYSTACK_SECRET_KEY: 'sk_test_unitfixture',
        PAYSTACK_CALLBACK_URL: 'http://localhost:3001/return',
      }),
    ).toThrow(/must remain disabled/);
  });

  it('validates Paystack signatures over exact raw bytes', () => {
    const service = new BillingService(
      {} as MerchantAccess,
      {} as never,
      new PaystackProvider(),
    );
    const raw = Buffer.from('{"event":"charge.success"}');
    const signature = createHmac('sha512', 'sk_test_unitfixture')
      .update(raw)
      .digest('hex');
    expect(service.verifyWebhook(raw, signature, undefined)).toBe(true);
    expect(service.verifyWebhook(raw, '0'.repeat(128), undefined)).toBe(false);
    expect(
      service.verifyWebhook(
        Buffer.from(raw.toString() + ' '),
        signature,
        undefined,
      ),
    ).toBe(false);
  });

  it('verifies Paystack timestamped webhook signatures with replay window', () => {
    const secret = 'whsec_unitfixture_0123456789abcdef';
    process.env.PAYSTACK_WEBHOOK_SECRETS = secret;
    const provider = new PaystackProvider();
    const raw = Buffer.from('{"event":"charge.success"}');
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha512', secret)
      .update(`${timestamp}.`)
      .update(raw)
      .digest('hex');
    const header = `t=${timestamp},v1=whk_testkey:${signature}`;
    expect(provider.verifyWebhook(raw, undefined, header)).toBe(true);
    expect(
      provider.verifyWebhook(
        raw,
        undefined,
        `t=${timestamp - 301},v1=whk_testkey:${signature}`,
      ),
    ).toBe(false);
  });

  it('initializes checkout with the server persisted amount and stable reference', async () => {
    const intent = {
      id: 'ca822858-a09a-4f5e-8f59-f429fb1b3f34',
      provider_reference: 'KLV-3a2198b624b849c895b06d95b61cc12c',
      expected_amount_minor: '12345',
      currency: 'NGN',
      status: 'INITIALIZING',
      createdNow: true,
    };
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ intent }])
      .mockResolvedValueOnce([
        {
          intent: {
            ...intent,
            status: 'CHECKOUT_READY',
            checkout_url: 'https://checkout.paystack.com/test',
          },
        },
      ]);
    const access = {
      withBusiness: (
        _actor: unknown,
        _business: unknown,
        _permission: unknown,
        callback: (manager: EntityManager) => Promise<unknown>,
      ) => callback({ query } as unknown as EntityManager),
    };
    let checkoutInput: CheckoutInput | undefined;
    const provider: PaymentProvider = {
      initializeCheckout: async (input) => {
        checkoutInput = input;
        return { authorizationUrl: 'https://checkout.paystack.com/test' };
      },
      verifyTransaction: async () => {
        throw new Error('Not expected in this test.');
      },
      verifyWebhook: () => false,
    };
    const service = new BillingService(
      access as unknown as MerchantAccess,
      {} as never,
      provider as PaystackProvider,
    );
    const result = await service.startCheckout(
      {} as MerchantPrincipal,
      '7905191d-88d6-42df-98bc-c017e72a957b',
      '8d144e84-67f6-40a5-ac03-e0dbde6f8a90',
      'daf3e7e9-30a9-416c-94da-0a14897fad9b',
      'owner@example.test',
    );
    expect(result.status).toBe('CHECKOUT_READY');
    expect(checkoutInput?.amountMinor).toBe(12345);
    expect(checkoutInput?.reference).toBe(intent.provider_reference);
    expect(checkoutInput?.email).toBe('owner@example.test');
  });
});
