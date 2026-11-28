import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { billingConfig } from '../config/env';
import type { OutboxOperation } from '../database/entities/outbox-operation.entity';
import { PaystackProvider } from './providers/paystack.provider';

@Injectable()
export class PaystackWebhookProcessor {
  private readonly config = billingConfig();

  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly provider: PaystackProvider,
  ) {}

  async execute(operation: Readonly<OutboxOperation>) {
    if (!this.config.enabled) throw new Error('Automated billing is disabled.');
    const receiptId = operation.metadata?.receiptId;
    if (typeof receiptId !== 'string' || !/^[0-9a-f-]{36}$/i.test(receiptId))
      throw new Error('Invalid billing receipt reference.');
    const [row] = await this.database.query<
      {
        receipt: {
          provider_reference: string | null;
          event_type: string;
          status: string;
        } | null;
      }[]
    >('SELECT public.kleva_billing_webhook_read($1) AS receipt', [receiptId]);
    const reference = row?.receipt?.provider_reference;
    if (!reference || row.receipt?.status !== 'RECEIVED') return;
    if (!['charge.success', 'charge.failed'].includes(row.receipt.event_type)) {
      await this.database.query(
        'SELECT public.kleva_billing_webhook_processed($1,$2,$3)',
        [receiptId, 'QUARANTINED', 'UNSUPPORTED_PROVIDER_EVENT'],
      );
      return;
    }
    const [contextRow] = await this.database.query<
      { context: { payerEmailHash: string; status: string } | null }[]
    >('SELECT public.kleva_billing_verification_context($1) AS context', [
      reference,
    ]);
    const context = contextRow?.context;
    if (!context) {
      await this.database.query(
        'SELECT public.kleva_billing_webhook_processed($1,$2,$3)',
        [receiptId, 'QUARANTINED', 'UNMATCHED_PAYMENT_REFERENCE'],
      );
      return;
    }
    const data = await this.provider.verifyTransaction(reference);
    const emailHash = data.customerEmail
      ? createHash('sha256')
          .update(data.customerEmail.trim().toLowerCase())
          .digest('hex')
      : '';
    await this.database.query(
      'SELECT public.kleva_billing_reconcile($1,$2,$3,$4,$5,$6)',
      [
        reference,
        data.status,
        data.amountMinor,
        data.currency,
        data.transactionId,
        emailHash,
      ],
    );
    await this.database.query(
      'SELECT public.kleva_billing_webhook_processed($1,$2,$3)',
      [receiptId, 'PROCESSED', null],
    );
  }
}
