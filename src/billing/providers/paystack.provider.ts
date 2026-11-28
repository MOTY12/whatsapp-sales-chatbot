import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { billingConfig } from '../../config/env';
import type {
  CheckoutInput,
  PaymentProvider,
  ProviderTransaction,
} from './payment-provider.interface';

export class PaymentProviderRejectedError extends Error {}

@Injectable()
export class PaystackProvider implements PaymentProvider {
  private readonly config = billingConfig();

  async initializeCheckout(input: CheckoutInput) {
    this.requireEnabled();
    const response = await fetch(
      'https://api.paystack.co/transaction/initialize',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.config.secretKey!}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          email: input.email,
          amount: input.amountMinor,
          currency: input.currency,
          reference: input.reference,
          callback_url: input.callbackUrl,
          metadata: { paymentIntentId: input.paymentIntentId },
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    const payload: unknown = await response.json();
    const data =
      payload && typeof payload === 'object'
        ? (payload as { data?: { authorization_url?: unknown } }).data
        : undefined;
    const authorizationUrl = data?.authorization_url;
    if (
      !response.ok ||
      typeof authorizationUrl !== 'string' ||
      !this.validCheckoutUrl(authorizationUrl)
    ) {
      throw new PaymentProviderRejectedError(
        'Provider rejected checkout initialization.',
      );
    }
    return { authorizationUrl };
  }

  async verifyTransaction(reference: string): Promise<ProviderTransaction> {
    this.requireEnabled();
    const response = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        headers: { authorization: `Bearer ${this.config.secretKey!}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok)
      throw new Error('Paystack transaction verification unavailable.');
    const payload: unknown = await response.json();
    const data =
      payload && typeof payload === 'object'
        ? (
            payload as {
              data?: {
                status?: unknown;
                amount?: unknown;
                currency?: unknown;
                id?: unknown;
                reference?: unknown;
                customer?: { email?: unknown };
              };
            }
          ).data
        : undefined;
    if (
      !data ||
      data.reference !== reference ||
      typeof data.status !== 'string' ||
      typeof data.amount !== 'number' ||
      !Number.isSafeInteger(data.amount) ||
      typeof data.currency !== 'string' ||
      typeof data.id !== 'number' ||
      !Number.isSafeInteger(data.id)
    )
      throw new Error('Paystack verification response invalid.');
    return {
      status: data.status,
      amountMinor: data.amount,
      currency: data.currency,
      transactionId: data.id,
      reference,
      ...(typeof data.customer?.email === 'string'
        ? { customerEmail: data.customer.email }
        : {}),
    };
  }

  verifyWebhook(
    rawBody: Buffer,
    legacySignature: string | undefined,
    timestampedSignature: string | undefined,
  ) {
    this.requireEnabled();
    if (!rawBody.length || rawBody.length > 256 * 1024) return false;
    if (timestampedSignature && this.config.webhookSecrets.length) {
      const values = timestampedSignature
        .split(',')
        .map((value) => value.trim());
      const timestampValue = values
        .find((value) => value.startsWith('t='))
        ?.slice(2);
      const timestamp = Number(timestampValue);
      const signatures = values
        .filter((value) => value.startsWith('v1='))
        .map((value) => value.slice(3))
        .map((value) => value.split(':', 2))
        .filter(
          ([keyId, digest]) =>
            /^whk_[A-Za-z0-9_-]{1,64}$/.test(keyId ?? '') &&
            /^[0-9a-f]{128}$/.test(digest ?? ''),
        )
        .map(([, digest]) => Buffer.from(digest ?? '', 'hex'));
      if (
        /^\d{10,13}$/.test(timestampValue ?? '') &&
        Number.isSafeInteger(timestamp) &&
        Math.abs(Date.now() / 1000 - timestamp) <= 300
      ) {
        const prefix = `${timestampValue}.`;
        for (const secret of this.config.webhookSecrets) {
          const expected = createHmac('sha512', secret)
            .update(prefix)
            .update(rawBody)
            .digest();
          if (
            signatures.some(
              (signature) =>
                signature.length === expected.length &&
                timingSafeEqual(expected, signature),
            )
          )
            return true;
        }
      }
    }
    if (!/^[0-9a-f]{128}$/i.test(legacySignature ?? '')) return false;
    const expected = createHmac('sha512', this.config.secretKey!)
      .update(rawBody)
      .digest();
    return timingSafeEqual(expected, Buffer.from(legacySignature!, 'hex'));
  }

  private requireEnabled() {
    if (!this.config.enabled)
      throw new ServiceUnavailableException(
        'Automated billing is not enabled.',
      );
  }

  private validCheckoutUrl(value: string) {
    try {
      const url = new URL(value);
      return (
        url.protocol === 'https:' &&
        (url.hostname === 'checkout.paystack.com' ||
          url.hostname === 'paystack.com' ||
          url.hostname.endsWith('.paystack.com'))
      );
    } catch {
      return false;
    }
  }
}
