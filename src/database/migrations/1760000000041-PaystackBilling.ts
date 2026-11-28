import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Paystack checkout attempts and durable webhook receipts attach to the existing commercial ledger. */
export class PaystackBilling1760000000041 implements MigrationInterface {
  name = 'PaystackBilling1760000000041';

  async up(r: QueryRunner): Promise<void> {
    await r.query(`
      ALTER TABLE public.commercial_pilot_payments DROP CONSTRAINT commercial_pilot_payments_method_check;
      ALTER TABLE public.commercial_pilot_payments ADD CONSTRAINT commercial_pilot_payments_method_check
        CHECK(method IN ('BANK_TRANSFER','EXTERNAL_REFERENCE','MANUAL_GATEWAY_CONFIRMATION','PAYSTACK'));
      CREATE TABLE public.billing_payment_intents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id uuid NOT NULL,
        invoice_id uuid NOT NULL,
        provider text NOT NULL CHECK(provider='paystack'),
        provider_reference varchar(80) NOT NULL UNIQUE,
        idempotency_key uuid NOT NULL,
        payer_email_hash char(64) NOT NULL CHECK(payer_email_hash ~ '^[0-9a-f]{64}$'),
        expected_amount_minor bigint NOT NULL CHECK(expected_amount_minor>0),
        currency char(3) NOT NULL CHECK(currency='NGN'),
        status text NOT NULL DEFAULT 'INITIALIZING' CHECK(status IN ('INITIALIZING','CHECKOUT_READY','PENDING','VERIFIED','RECONCILED','FAILED','EXPIRED','UNCERTAIN')),
        checkout_url text,
        provider_transaction_id bigint,
        safe_failure_category varchar(48),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(business_id,id),
        UNIQUE(business_id,idempotency_key),
        FOREIGN KEY(business_id,invoice_id) REFERENCES public.commercial_pilot_invoices(business_id,id) ON DELETE RESTRICT,
        CHECK(checkout_url IS NULL OR length(checkout_url)<=2048)
      );
      CREATE UNIQUE INDEX uq_billing_intent_open_invoice ON public.billing_payment_intents(business_id,invoice_id)
        WHERE status IN ('INITIALIZING','CHECKOUT_READY','PENDING','VERIFIED','UNCERTAIN');
      CREATE TABLE public.billing_webhook_receipts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        event_hash char(64) NOT NULL UNIQUE CHECK(event_hash ~ '^[0-9a-f]{64}$'),
        provider_reference varchar(80),
        event_type varchar(80) NOT NULL,
        status text NOT NULL DEFAULT 'RECEIVED' CHECK(status IN ('RECEIVED','PROCESSED','QUARANTINED')),
        safe_failure_category varchar(48),
        received_at timestamptz NOT NULL DEFAULT now(),
        processed_at timestamptz
      );
      CREATE INDEX idx_billing_webhook_pending ON public.billing_webhook_receipts(received_at,id) WHERE status='RECEIVED';
      CREATE UNIQUE INDEX uq_commercial_paystack_transaction ON public.commercial_pilot_payments(evidence_reference)
        WHERE method='PAYSTACK';
      ALTER TABLE public.billing_payment_intents ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.billing_payment_intents FORCE ROW LEVEL SECURITY;
      CREATE POLICY billing_intents_tenant ON public.billing_payment_intents
        USING(business_id=NULLIF(current_setting('kleva.business_id',true),'')::uuid AND public.kleva_current_role()='owner')
        WITH CHECK(business_id=NULLIF(current_setting('kleva.business_id',true),'')::uuid AND public.kleva_current_role()='owner');
      CREATE POLICY billing_intents_internal ON public.billing_payment_intents
        USING(current_user::text !~ '^kleva_(merchant|identity|runtime|pilot_operator)_')
        WITH CHECK(current_user::text !~ '^kleva_(merchant|identity|runtime|pilot_operator)_');
      ALTER TABLE public.billing_webhook_receipts ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.billing_webhook_receipts FORCE ROW LEVEL SECURITY;
      CREATE POLICY billing_webhook_migration_only ON public.billing_webhook_receipts
        USING(current_user::text ~ '^kleva_migration(_|$)') WITH CHECK(current_user::text ~ '^kleva_migration(_|$)');

      CREATE FUNCTION public.kleva_billing_intent_create(target_invoice uuid, request_key uuid, email_hash text)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid;
        invoice public.commercial_pilot_invoices%ROWTYPE; result public.billing_payment_intents%ROWTYPE;
      BEGIN
        IF tenant IS NULL OR public.kleva_current_role() IS DISTINCT FROM 'owner' OR request_key IS NULL OR email_hash !~ '^[0-9a-f]{64}$' THEN
          RAISE EXCEPTION 'billing checkout denied' USING ERRCODE='42501';
        END IF;
        SELECT * INTO invoice FROM public.commercial_pilot_invoices i WHERE i.business_id=tenant AND i.id=target_invoice FOR UPDATE;
        IF NOT FOUND OR invoice.status NOT IN ('ISSUED','PARTIALLY_PAID','OVERDUE') OR invoice.paid_amount>=invoice.amount THEN
          RAISE EXCEPTION 'invoice is not payable' USING ERRCODE='22023';
        END IF;
        SELECT * INTO result FROM public.billing_payment_intents p WHERE p.business_id=tenant AND p.idempotency_key=request_key;
        IF FOUND THEN
          IF result.invoice_id<>target_invoice OR result.payer_email_hash<>email_hash THEN RAISE EXCEPTION 'billing request key is already in use' USING ERRCODE='23505'; END IF;
          RETURN (to_jsonb(result)-'business_id'-'payer_email_hash')||jsonb_build_object('createdNow',false);
        END IF;
        UPDATE public.billing_payment_intents SET status='UNCERTAIN',safe_failure_category='INITIALIZATION_LEASE_EXPIRED',updated_at=now()
          WHERE business_id=tenant AND invoice_id=target_invoice AND status='INITIALIZING' AND created_at<now()-interval '2 minutes';
        SELECT * INTO result FROM public.billing_payment_intents p WHERE p.business_id=tenant AND p.invoice_id=target_invoice
          AND p.status IN ('INITIALIZING','CHECKOUT_READY','PENDING','VERIFIED','UNCERTAIN') FOR UPDATE;
        IF FOUND THEN
          IF result.payer_email_hash<>email_hash THEN RAISE EXCEPTION 'billing payer does not match open checkout' USING ERRCODE='23505'; END IF;
          RETURN (to_jsonb(result)-'business_id'-'payer_email_hash')||jsonb_build_object('createdNow',false);
        END IF;
        INSERT INTO public.billing_payment_intents(business_id,invoice_id,provider,provider_reference,idempotency_key,payer_email_hash,expected_amount_minor,currency)
        VALUES(tenant,target_invoice,'paystack','KLV-'||replace(gen_random_uuid()::text,'-',''),request_key,email_hash,
          ((invoice.amount-invoice.paid_amount)*100)::bigint,invoice.currency) RETURNING * INTO result;
        RETURN (to_jsonb(result)-'business_id'-'payer_email_hash')||jsonb_build_object('createdNow',true);
      END $$;

      CREATE FUNCTION public.kleva_billing_intent_checkout(target_id uuid, next_status text, checkout text, failure text)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; result public.billing_payment_intents%ROWTYPE;
      BEGIN
        IF tenant IS NULL OR public.kleva_current_role() IS DISTINCT FROM 'owner' OR next_status NOT IN ('CHECKOUT_READY','UNCERTAIN','FAILED') THEN
          RAISE EXCEPTION 'billing checkout denied' USING ERRCODE='42501';
        END IF;
        UPDATE public.billing_payment_intents SET status=next_status,checkout_url=CASE WHEN next_status='CHECKOUT_READY' THEN checkout ELSE NULL END,
          safe_failure_category=failure,updated_at=now()
          WHERE id=target_id AND business_id=tenant AND status='INITIALIZING' RETURNING * INTO result;
        IF NOT FOUND THEN SELECT * INTO result FROM public.billing_payment_intents WHERE id=target_id AND business_id=tenant; END IF;
        IF NOT FOUND THEN RAISE EXCEPTION 'payment intent unavailable' USING ERRCODE='22023'; END IF;
        RETURN to_jsonb(result)-'business_id'-'payer_email_hash';
      END $$;

      CREATE FUNCTION public.kleva_billing_intent_read(target_id uuid)
      RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; result jsonb;
      BEGIN
        IF tenant IS NULL OR public.kleva_current_role() IS DISTINCT FROM 'owner' THEN RAISE EXCEPTION 'billing access denied' USING ERRCODE='42501'; END IF;
        SELECT to_jsonb(p)-'business_id'-'payer_email_hash' INTO result FROM public.billing_payment_intents p WHERE p.id=target_id AND p.business_id=tenant;
        RETURN result;
      END $$;

      CREATE FUNCTION public.kleva_billing_webhook_accept(hash text, event_name text, provider_ref text)
      RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE receipt uuid; BEGIN
        IF session_user::text !~ '^kleva_runtime_' OR hash !~ '^[0-9a-f]{64}$' OR length(event_name) NOT BETWEEN 1 AND 80
          OR (provider_ref IS NOT NULL AND length(provider_ref)>80) THEN RAISE EXCEPTION 'billing webhook unavailable' USING ERRCODE='42501'; END IF;
        INSERT INTO public.billing_webhook_receipts(event_hash,event_type,provider_reference)
          VALUES(hash,event_name,provider_ref) ON CONFLICT(event_hash) DO NOTHING RETURNING id INTO receipt;
        IF receipt IS NULL THEN SELECT id INTO receipt FROM public.billing_webhook_receipts WHERE event_hash=hash; RETURN receipt; END IF;
        IF provider_ref IS NOT NULL THEN
          INSERT INTO public.outbox_operations(id,"businessId",operation,metadata)
          VALUES(receipt,NULL,'billing.paystack.reconcile',jsonb_build_object('receiptId',receipt::text)) ON CONFLICT(id) DO NOTHING;
        ELSE
          UPDATE public.billing_webhook_receipts SET status='QUARANTINED',safe_failure_category='MISSING_PROVIDER_REFERENCE',processed_at=now() WHERE id=receipt;
        END IF;
        RETURN receipt;
      END $$;

      CREATE FUNCTION public.kleva_billing_webhook_read(target_id uuid)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' THEN RAISE EXCEPTION 'billing worker denied' USING ERRCODE='42501'; END IF;
        RETURN (SELECT to_jsonb(r) FROM public.billing_webhook_receipts r WHERE r.id=target_id);
      END $$;

      CREATE FUNCTION public.kleva_billing_verification_context(provider_ref text)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' THEN RAISE EXCEPTION 'billing worker denied' USING ERRCODE='42501'; END IF;
        RETURN (SELECT jsonb_build_object('amountMinor',p.expected_amount_minor,'currency',p.currency,'payerEmailHash',p.payer_email_hash,'status',p.status)
          FROM public.billing_payment_intents p WHERE p.provider_reference=provider_ref);
      END $$;

      CREATE FUNCTION public.kleva_billing_reconcile(provider_ref text, provider_status text, amount_minor bigint, currency_code text, transaction_id bigint, email_hash text)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE p public.billing_payment_intents%ROWTYPE; invoice public.commercial_pilot_invoices%ROWTYPE; payment uuid; value numeric(14,2);
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' THEN RAISE EXCEPTION 'billing worker denied' USING ERRCODE='42501'; END IF;
        SELECT * INTO p FROM public.billing_payment_intents WHERE provider_reference=provider_ref FOR UPDATE;
        IF NOT FOUND THEN RETURN false; END IF;
        SELECT * INTO invoice FROM public.commercial_pilot_invoices WHERE business_id=p.business_id AND id=p.invoice_id FOR UPDATE;
        IF p.status='RECONCILED' THEN RETURN true; END IF;
        IF provider_status IS DISTINCT FROM 'success' OR amount_minor<>p.expected_amount_minor OR currency_code<>p.currency OR transaction_id IS NULL OR email_hash IS DISTINCT FROM p.payer_email_hash THEN
          UPDATE public.billing_payment_intents SET status='FAILED',safe_failure_category='PROVIDER_TRANSACTION_MISMATCH',updated_at=now() WHERE id=p.id;
          RETURN false;
        END IF;
        IF EXISTS(SELECT 1 FROM public.commercial_pilot_payments WHERE reference_scope='paystack' AND external_reference=provider_ref) THEN
          UPDATE public.billing_payment_intents SET status='RECONCILED',provider_transaction_id=transaction_id,updated_at=now() WHERE id=p.id;
          RETURN true;
        END IF;
        IF EXISTS(SELECT 1 FROM public.commercial_pilot_payments WHERE method='PAYSTACK' AND evidence_reference='paystack-transaction:'||transaction_id) THEN
          UPDATE public.billing_payment_intents SET status='UNCERTAIN',safe_failure_category='DUPLICATE_PROVIDER_TRANSACTION',updated_at=now() WHERE id=p.id;
          RETURN false;
        END IF;
        IF invoice.amount-invoice.paid_amount < p.expected_amount_minor::numeric/100 THEN
          UPDATE public.billing_payment_intents SET status='UNCERTAIN',safe_failure_category='INVOICE_BALANCE_CHANGED',updated_at=now() WHERE id=p.id;
          RETURN false;
        END IF;
        value:=p.expected_amount_minor::numeric/100;
        INSERT INTO public.commercial_pilot_payments(business_id,invoice_id,currency,amount,method,reference_scope,external_reference,received_at,evidence_reference,created_by,status,confirmed_by,confirmed_at)
          VALUES(p.business_id,p.invoice_id,p.currency,value,'PAYSTACK','paystack',provider_ref,now(),'paystack-transaction:'||transaction_id,'system:paystack','CONFIRMED','system:paystack',now()) RETURNING id INTO payment;
        UPDATE public.commercial_pilot_invoices SET paid_amount=paid_amount+value,status=CASE WHEN paid_amount+value=amount THEN 'PAID' ELSE 'PARTIALLY_PAID' END,updated_at=now() WHERE id=invoice.id;
        INSERT INTO public.commercial_pilot_audit_events(business_id,enrollment_id,actor,action,affected_record,summary,evidence_reference)
          VALUES(invoice.business_id,invoice.enrollment_id,'system:paystack','PAYMENT_CONFIRMED',payment,jsonb_build_object('provider','paystack','transactionId',transaction_id,'currency',p.currency), 'paystack-transaction:'||transaction_id);
        UPDATE public.billing_payment_intents SET status='RECONCILED',provider_transaction_id=transaction_id,safe_failure_category=NULL,updated_at=now() WHERE id=p.id;
        RETURN true;
      END $$;

      CREATE FUNCTION public.kleva_billing_webhook_processed(target_id uuid, next_status text, failure text)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' THEN RAISE EXCEPTION 'billing worker denied' USING ERRCODE='42501'; END IF;
        IF next_status NOT IN ('PROCESSED','QUARANTINED') OR (failure IS NOT NULL AND failure !~ '^[A-Z0-9_]{1,48}$') THEN
          RAISE EXCEPTION 'billing webhook status invalid' USING ERRCODE='22023';
        END IF;
        UPDATE public.billing_webhook_receipts SET status=next_status,safe_failure_category=failure,processed_at=now() WHERE id=target_id AND status='RECEIVED';
        RETURN FOUND;
      END $$;

      REVOKE ALL ON FUNCTION public.kleva_billing_intent_create(uuid,uuid,text),public.kleva_billing_intent_checkout(uuid,text,text,text),public.kleva_billing_intent_read(uuid),public.kleva_billing_webhook_accept(text,text,text),public.kleva_billing_webhook_read(uuid),public.kleva_billing_verification_context(text),public.kleva_billing_reconcile(text,text,bigint,text,bigint,text),public.kleva_billing_webhook_processed(uuid,text,text) FROM PUBLIC;
      DO $$ DECLARE r text; BEGIN
        FOR r IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'kleva_merchant_%' LOOP
          EXECUTE format('GRANT EXECUTE ON FUNCTION public.kleva_billing_intent_create(uuid,uuid,text),public.kleva_billing_intent_checkout(uuid,text,text,text),public.kleva_billing_intent_read(uuid) TO %I',r);
        END LOOP;
        FOR r IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'kleva_runtime_%' LOOP
          EXECUTE format('GRANT EXECUTE ON FUNCTION public.kleva_billing_webhook_accept(text,text,text),public.kleva_billing_webhook_read(uuid),public.kleva_billing_verification_context(text),public.kleva_billing_reconcile(text,text,bigint,text,bigint,text),public.kleva_billing_webhook_processed(uuid,text,text) TO %I',r);
        END LOOP;
      END $$;
    `);
  }

  async down(r: QueryRunner): Promise<void> {
    await r.query(`
      REVOKE ALL ON FUNCTION public.kleva_billing_intent_create(uuid,uuid,text),public.kleva_billing_intent_checkout(uuid,text,text,text),public.kleva_billing_intent_read(uuid),public.kleva_billing_webhook_accept(text,text,text),public.kleva_billing_webhook_read(uuid),public.kleva_billing_verification_context(text),public.kleva_billing_reconcile(text,text,bigint,text,bigint,text),public.kleva_billing_webhook_processed(uuid,text,text) FROM PUBLIC;
      DROP FUNCTION public.kleva_billing_webhook_processed(uuid,text,text);
      DROP FUNCTION public.kleva_billing_reconcile(text,text,bigint,text,bigint,text);
      DROP FUNCTION public.kleva_billing_verification_context(text);
      DROP FUNCTION public.kleva_billing_webhook_read(uuid);
      DROP FUNCTION public.kleva_billing_webhook_accept(text,text,text);
      DROP FUNCTION public.kleva_billing_intent_read(uuid);
      DROP FUNCTION public.kleva_billing_intent_checkout(uuid,text,text,text);
      DROP FUNCTION public.kleva_billing_intent_create(uuid,uuid,text);
      DROP TABLE public.billing_webhook_receipts;
      DROP TABLE public.billing_payment_intents;
      DROP INDEX public.uq_commercial_paystack_transaction;
      ALTER TABLE public.commercial_pilot_payments DROP CONSTRAINT commercial_pilot_payments_method_check;
      ALTER TABLE public.commercial_pilot_payments ADD CONSTRAINT commercial_pilot_payments_method_check
        CHECK(method IN ('BANK_TRANSFER','EXTERNAL_REFERENCE','MANUAL_GATEWAY_CONFIRMATION'));
    `);
  }
}
