import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { billingConfig } from '../config/env';
import type { MerchantPrincipal } from '../Auth/auth.service';
import { MerchantAccess } from '../Auth/merchant-access.service';
import {
  PaymentProviderRejectedError,
  PaystackProvider,
} from './providers/paystack.provider';

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const emailPattern = /^[^\s@]{1,128}@[^\s@.]{1,63}(?:\.[^\s@.]{1,63})+$/;
type Intent = {
  id: string;
  provider_reference: string;
  expected_amount_minor: string | number;
  currency: string;
  status: string;
  checkout_url?: string | null;
  createdNow?: boolean;
};

function row<T>(manager: EntityManager, sql: string, parameters: unknown[]) {
  return manager.query<T[]>(sql, parameters).then((rows) => rows[0]);
}

export function ngnToKobo(amount: string): number {
  if (!/^(0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(amount))
    throw new BadRequestException('Invalid NGN amount.');
  const [whole, fraction = ''] = amount.split('.');
  const result = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (result <= 0n || result > BigInt(Number.MAX_SAFE_INTEGER))
    throw new BadRequestException('NGN amount is outside the supported range.');
  return Number(result);
}

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);
  private readonly config = billingConfig();

  constructor(
    private readonly access: MerchantAccess,
    @InjectDataSource() private readonly database: DataSource,
    private readonly provider: PaystackProvider,
  ) {}

  status(actor: MerchantPrincipal, businessId: string) {
    return this.access.withBusiness(actor, businessId, 'business.read', () =>
      Promise.resolve({
        automatedCheckoutEnabled: this.config.enabled,
        recurringBillingEnabled: false,
        prepaidTopupsEnabled: false,
      }),
    );
  }

  async startCheckout(
    actor: MerchantPrincipal,
    businessId: string,
    invoiceId: string,
    idempotencyKey: string,
    payerEmail: string,
  ) {
    this.requireEnabled();
    if (
      !uuid.test(invoiceId) ||
      !uuid.test(idempotencyKey) ||
      !emailPattern.test(payerEmail)
    )
      throw new BadRequestException(
        'Provide a valid invoice, request key, and billing email.',
      );
    const intent = await this.access.withBusiness(
      actor,
      businessId,
      'business.update',
      async (manager) => {
        try {
          const result = await row<{ intent: Intent }>(
            manager,
            'SELECT public.kleva_billing_intent_create($1,$2,$3) AS intent',
            [
              invoiceId,
              idempotencyKey,
              createHash('sha256')
                .update(payerEmail.trim().toLowerCase())
                .digest('hex'),
            ],
          );
          return result?.intent;
        } catch (error) {
          this.mapDbError(error);
        }
      },
    );
    if (!intent)
      throw new ServiceUnavailableException('Checkout could not be prepared.');
    if (intent.status !== 'INITIALIZING' || !intent.createdNow) return intent;

    try {
      const { authorizationUrl } = await this.provider.initializeCheckout({
        email: payerEmail,
        amountMinor: Number(intent.expected_amount_minor),
        currency: intent.currency,
        reference: intent.provider_reference,
        callbackUrl: this.config.callbackUrl!,
        paymentIntentId: intent.id,
      });
      return await this.setIntentStatus(
        actor,
        businessId,
        intent.id,
        'CHECKOUT_READY',
        authorizationUrl,
        null,
      );
    } catch (error) {
      if (error instanceof PaymentProviderRejectedError) {
        await this.setIntentStatus(
          actor,
          businessId,
          intent.id,
          'FAILED',
          null,
          'PROVIDER_INITIALIZATION_REJECTED',
        );
        throw new ServiceUnavailableException(
          'Paystack checkout could not be initialized.',
        );
      }
      // The provider may have accepted initialization before a timeout. Keep the stable reference for later review.
      await this.setIntentStatus(
        actor,
        businessId,
        intent.id,
        'UNCERTAIN',
        null,
        'PROVIDER_INITIALIZATION_UNCERTAIN',
      );
      this.logger.warn({
        event: 'billing.checkout_initialization_uncertain',
        intentId: intent.id,
      });
      throw new ServiceUnavailableException(
        'Checkout status is uncertain. Refresh billing before trying again.',
      );
    }
  }

  async readIntent(
    actor: MerchantPrincipal,
    businessId: string,
    intentId: string,
  ) {
    this.requireEnabled();
    if (!uuid.test(intentId))
      throw new BadRequestException('Invalid payment intent.');
    return this.access.withBusiness(
      actor,
      businessId,
      'business.read',
      async (manager) => {
        try {
          const result = await row<{ intent: Intent }>(
            manager,
            'SELECT public.kleva_billing_intent_read($1) AS intent',
            [intentId],
          );
          return result?.intent ?? null;
        } catch (error) {
          this.mapDbError(error);
        }
      },
    );
  }

  verifyWebhook(
    rawBody: Buffer,
    legacySignature: string | undefined,
    timestampedSignature: string | undefined,
  ) {
    this.requireEnabled();
    return this.provider.verifyWebhook(
      rawBody,
      legacySignature,
      timestampedSignature,
    );
  }

  async acceptWebhook(rawBody: Buffer) {
    this.requireEnabled();
    let event: { event?: unknown; data?: { reference?: unknown } };
    try {
      event = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(rawBody),
      ) as typeof event;
    } catch {
      throw new BadRequestException('Invalid Paystack webhook JSON.');
    }
    if (
      typeof event.event !== 'string' ||
      event.event.length > 80 ||
      (event.data?.reference !== undefined &&
        (typeof event.data.reference !== 'string' ||
          event.data.reference.length > 80))
    )
      throw new BadRequestException('Invalid Paystack webhook event.');
    const hash = createHash('sha256').update(rawBody).digest('hex');
    await this.database.query(
      'SELECT public.kleva_billing_webhook_accept($1,$2,$3)',
      [
        hash,
        event.event,
        typeof event.data?.reference === 'string' ? event.data.reference : null,
      ],
    );
    this.logger.log({
      event: 'billing.paystack_webhook.accepted',
      eventType: event.event,
      eventHash: hash,
    });
    return { received: true };
  }

  private async setIntentStatus(
    actor: MerchantPrincipal,
    businessId: string,
    id: string,
    status: string,
    url: string | null,
    failure: string | null,
  ) {
    return this.access.withBusiness(
      actor,
      businessId,
      'business.update',
      async (manager) => {
        const result = await row<{ intent: Intent }>(
          manager,
          'SELECT public.kleva_billing_intent_checkout($1,$2,$3,$4) AS intent',
          [id, status, url, failure],
        );
        return result?.intent;
      },
    );
  }

  private requireEnabled() {
    if (!this.config.enabled)
      throw new ServiceUnavailableException(
        'Automated billing is not enabled.',
      );
  }

  private mapDbError(error: unknown): never {
    const code =
      (error as { code?: string; driverError?: { code?: string } })?.code ??
      (error as { driverError?: { code?: string } })?.driverError?.code;
    if (code === '42501') throw new ForbiddenException();
    if (code === '22023')
      throw new ConflictException(
        'This invoice is not available for checkout.',
      );
    if (code === '23505')
      throw new ConflictException(
        'A checkout for this invoice already exists.',
      );
    throw new ServiceUnavailableException(
      'Billing is temporarily unavailable.',
    );
  }
}
