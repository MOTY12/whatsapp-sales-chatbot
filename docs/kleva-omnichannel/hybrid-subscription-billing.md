# BILLING-001 — Paystack checkout foundation

## Status and boundary

This is a gated first implementation slice, not completion of BILLING-001 or a production billing approval. It links a hosted, one-time Paystack checkout attempt to an **already issued** invoice in `commercial_pilot_invoices`, reconciles independently verified transactions into the existing `commercial_pilot_payments` ledger, and records an immutable commercial audit event. It does not create plans, subscription periods, renewal invoices, usage charges, top-ups, refunds, or financial adjustments. It does not activate a subscription, grant usage allowances, or turn on AI/channel automation. Manual payment confirmation remains supported.

Recurring payments, top-ups, automated renewal, and service restriction are explicitly disabled. Do not enable them by setting a flag; they are not implemented. Existing BILLING-001 dependencies `QA-002`, `PILOT-001`, and `METER-001` remain in force.

## Checkout and reconciliation flow

1. An authenticated business owner submits an existing invoice ID, request UUID, and billing email through the merchant billing API. The NestJS session and CSRF checks remain in force; `MerchantAccess` establishes the business context.
2. `kleva_billing_intent_create` locks and validates the invoice and records the exact unpaid balance in kobo. It creates one stable provider reference, stores a SHA-256 hash of the normalized billing email, and returns the same intent for retries. A different invoice cannot reuse the same idempotency key.
3. The backend calls Paystack's fixed API host and sends the server-stored amount/reference. It accepts only HTTPS checkout URLs on a `paystack.com` host. An initialization timeout becomes `UNCERTAIN`; it does not silently mint a new reference or repeat initialization. A stale `INITIALIZING` intent is converted to uncertain on the next attempt.
4. `POST /webhooks/paystack` prefers Paystack's timestamped `Paystack-Signature` when signing secrets are configured: HMAC-SHA512 over `<timestamp>.<raw bytes>`, a 300-second time window, and constant-time comparison across active rotation secrets. It also supports the legacy `x-paystack-signature` HMAC-SHA512 raw-body header during migration. It stores a payload hash, event type, and provider reference, not the raw webhook or customer content, then inserts a durable `billing.paystack.reconcile` outbox operation in the same SQL function. Duplicate identical deliveries do not enqueue a second receipt.
5. The existing BullMQ worker fetches the transaction from Paystack's fixed verification endpoint. It compares the persisted reference, expected amount, NGN currency, transaction ID, and payer email hash before invoking the transactional reconciliation function.
6. Reconciliation locks the intent and invoice, inserts one confirmed Paystack payment into the existing ledger, updates the exact invoice balance, and writes an audit record. A unique Paystack transaction evidence index prevents one provider transaction being allocated to two invoices. Unmatched references are quarantined; mismatches do not settle the invoice.

The browser return URL is not evidence of payment. Dashboard query parameters never render a payment-success state. The UI only offers hosted checkout for an outstanding invoice when backend billing configuration is enabled and the current member is an owner.

## Environment

All values below are backend-only. Never prefix secret values with `NEXT_PUBLIC_`.

```env
BILLING_ENABLED=false
PAYSTACK_SECRET_KEY=
PAYSTACK_WEBHOOK_SECRETS=
PAYSTACK_CALLBACK_URL=http://localhost:3001/dashboard/commercial
BILLING_RECURRING_ENABLED=false
BILLING_TOPUPS_ENABLED=false
```

The development secret must be a Paystack test secret (`sk_test_...`). Production requires a live secret and an HTTPS callback URL. Billing is inert by default. The application currently rejects enabling recurring payments or top-ups. Paystack's secret key is used only by NestJS; no public key or card data is sent to the browser. Do not use a live key for local testing.

Configure Paystack's webhook URL to the deployed NestJS `/webhooks/paystack` endpoint. Generate the `whsec_...` signing secret in Paystack and set `PAYSTACK_WEBHOOK_SECRETS`; use a comma-separated list during an approved key rotation overlap. Keep `PAYSTACK_SECRET_KEY` while legacy `x-paystack-signature` events are delivered. The API secret is also used only by the backend for transaction initialization and verification. Rotate both credentials through the secret manager process; never log them.

## Database and rollback

Migration `1760000000041-PaystackBilling` is additive. It creates forced-RLS payment-intent and webhook-receipt tables, narrow tenant/runtime SECURITY DEFINER functions, and extends the existing payment method constraint for `PAYSTACK`. It does not grant direct table access to merchant/runtime roles. Apply it only with the normal migration-role workflow. The migration must be tested against a disposable PostgreSQL database with the existing commercial schema and restricted roles before deployment.

Rollback is only suitable before any Paystack payment has been recorded. The migration's down path restores the prior payment method constraint; it will correctly fail if Paystack rows would violate that constraint. Do not delete financial records to force rollback. Preserve the forward migration and use a reviewed forward fix if records exist.

## Operational limitations and approvals

- The platform-admin app has gated invoice creation/issuance and finance/reconciliation visibility under PLATFORM-001. It cannot confirm or reverse payments; the Paystack reconciliation worker remains authoritative for hosted payment settlement.
- The merchant page has a hosted checkout action and exact invoice outstanding balance. The platform has a gated finance overview and invoice reconciliation detail under PLATFORM-001; these are read-only regarding settlement and do not replace the worker's verified Paystack reconciliation. There is no subscription plan selector, invoice PDF, detailed merchant payment-intent polling/return page, top-up workflow, or cancellation controls.
- This implementation handles payment verification and invoice settlement only. Commercial activation and entitlement provisioning still follow the separately approved manual PILOT-001 process.
- There are no approved prices, tax treatment, recurring terms, refund/chargeback policy, usage rates, or overdue service-restriction policy in code. Product, finance, legal/accounting and operational approvals are required.
- Never describe a transaction as delivered to Kleva until a verified Paystack response reconciles it. Provider settlement/reversal events and finance investigation procedures are not yet implemented.
- Phase 0 PostgreSQL/Redis baseline was unavailable in the current local session. Migration apply/revert/reapply, RLS/grant behavior, queue recovery, and a complete provider-fixture integration run remain required before this feature can be verified.

## Provider references

- Verified against official Paystack documentation on 2026-11-28:
  - [Webhooks and signature verification](https://paystack.com/docs/payments/webhooks/) — timestamped `Paystack-Signature`, legacy `x-paystack-signature`, raw-body HMAC and replay window.
  - [Transaction verification](https://paystack.com/docs/v2/payments/online/verify-payments) — server-side transaction status, amount in minor units, currency and reference verification.
- [Paystack recurring subscriptions](https://paystack.com/docs/v2/payments/recurring/subscriptions) — provider-managed recurring lifecycle; not implemented in this slice.
