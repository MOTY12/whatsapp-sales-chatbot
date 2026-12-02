import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Session-authorized, actor-attributed invoice administration and read models. */
export class PlatformInvoiceAdministration1760000000044 implements MigrationInterface {
  name = 'PlatformInvoiceAdministration1760000000044';

  async up(r: QueryRunner): Promise<void> {
    await r.query(`
      ALTER TABLE public.platform_admin_operators
        DROP CONSTRAINT platform_admin_operators_permissions_check;
      ALTER TABLE public.platform_admin_operators ADD CONSTRAINT platform_admin_operators_permissions_check
        CHECK (permissions <@ ARRAY[
          'platform.overview.read','platform.business.read','platform.commercial.read',
          'platform.finance.read','platform.usage.read','platform.operations.read',
          'platform.audit.read','platform.support.manage','platform.operator.manage',
          'platform.notification.manage','platform.package.read','platform.package.create',
          'platform.package.version.create','platform.package.approve',
          'platform.invoice.read','platform.invoice.create','platform.invoice.issue',
          'platform.payment.read','platform.billing.reconciliation.read'
        ]::text[]);

      ALTER TABLE public.platform_admin_action_receipts
        DROP CONSTRAINT platform_admin_action_receipts_action_check;
      ALTER TABLE public.platform_admin_action_receipts ADD CONSTRAINT platform_admin_action_receipts_action_check
        CHECK(action IN ('PACKAGE_CREATE','PACKAGE_VERSION_CREATE','PACKAGE_APPROVE','COMMERCIAL_INVOICE_CREATE','COMMERCIAL_INVOICE_ISSUE'));

      CREATE TABLE public.platform_admin_invoice_reauth_attempts (
        state_digest char(64) PRIMARY KEY CHECK(state_digest ~ '^[0-9a-f]{64}$'),
        binding_digest char(64) NOT NULL CHECK(binding_digest ~ '^[0-9a-f]{64}$'),
        operator_id uuid NOT NULL REFERENCES public.platform_admin_operators(id) ON DELETE CASCADE,
        session_digest char(64) NOT NULL CHECK(session_digest ~ '^[0-9a-f]{64}$'),
        invoice_id uuid NOT NULL REFERENCES public.commercial_pilot_invoices(id) ON DELETE CASCADE,
        invoice_snapshot jsonb NOT NULL CHECK(jsonb_typeof(invoice_snapshot)='object'),
        nonce text NOT NULL, verifier text NOT NULL,
        expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_platform_invoice_reauth_expiry ON public.platform_admin_invoice_reauth_attempts(expires_at);
      CREATE TABLE public.platform_admin_invoice_auth_proofs (
        proof_digest char(64) PRIMARY KEY CHECK(proof_digest ~ '^[0-9a-f]{64}$'),
        operator_id uuid NOT NULL REFERENCES public.platform_admin_operators(id) ON DELETE CASCADE,
        session_digest char(64) NOT NULL CHECK(session_digest ~ '^[0-9a-f]{64}$'),
        invoice_id uuid NOT NULL REFERENCES public.commercial_pilot_invoices(id) ON DELETE CASCADE,
        invoice_snapshot jsonb NOT NULL CHECK(jsonb_typeof(invoice_snapshot)='object'),
        action text NOT NULL CHECK(action='COMMERCIAL_INVOICE_ISSUE'),
        auth_time timestamptz NOT NULL,
        expires_at timestamptz NOT NULL,
        consumed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_platform_invoice_proof_expiry ON public.platform_admin_invoice_auth_proofs(expires_at) WHERE consumed_at IS NULL;
      ALTER TABLE public.platform_admin_invoice_reauth_attempts ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.platform_admin_invoice_reauth_attempts FORCE ROW LEVEL SECURITY;
      CREATE POLICY platform_admin_invoice_reauth_migration_only ON public.platform_admin_invoice_reauth_attempts
        USING(current_user::text ~ '^kleva_migration(_|$)') WITH CHECK(current_user::text ~ '^kleva_migration(_|$)');
      ALTER TABLE public.platform_admin_invoice_auth_proofs ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.platform_admin_invoice_auth_proofs FORCE ROW LEVEL SECURITY;
      CREATE POLICY platform_admin_invoice_proofs_migration_only ON public.platform_admin_invoice_auth_proofs
        USING(current_user::text ~ '^kleva_migration(_|$)') WITH CHECK(current_user::text ~ '^kleva_migration(_|$)');

      CREATE INDEX idx_commercial_invoice_admin_issued ON public.commercial_pilot_invoices(issued_at DESC,id DESC);
      CREATE INDEX idx_commercial_invoice_admin_status_due ON public.commercial_pilot_invoices(status,due_at,id);
      CREATE INDEX idx_billing_payment_intent_invoice_status ON public.billing_payment_intents(invoice_id,status,created_at DESC);
      CREATE INDEX idx_commercial_audit_invoice ON public.commercial_pilot_audit_events(affected_record,created_at DESC)
        WHERE action IN ('INVOICE_DRAFTED','INVOICE_ISSUED');

      CREATE FUNCTION public.kleva_platform_admin_invoice_authorize(session_hash text,required_permission text)
      RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE operator_key uuid; session_key uuid; permissions_value text[];
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' OR session_hash !~ '^[0-9a-f]{64}$' OR
          required_permission NOT IN ('platform.invoice.read','platform.invoice.create','platform.invoice.issue','platform.payment.read','platform.billing.reconciliation.read','platform.finance.read') THEN
          RAISE EXCEPTION 'invoice administration denied' USING ERRCODE='42501';
        END IF;
        SELECT o.id INTO operator_key FROM public.platform_admin_sessions s
          JOIN public.platform_admin_operators o ON o.id=s.operator_id
          WHERE s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND o.status='ACTIVE';
        IF operator_key IS NULL THEN RAISE EXCEPTION 'invoice administration denied' USING ERRCODE='42501'; END IF;
        SELECT o.permissions INTO permissions_value FROM public.platform_admin_operators o
          WHERE o.id=operator_key AND o.status='ACTIVE' FOR UPDATE;
        SELECT s.id INTO session_key FROM public.platform_admin_sessions s
          WHERE s.operator_id=operator_key AND s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() FOR UPDATE;
        IF session_key IS NULL OR NOT required_permission=ANY(COALESCE(permissions_value,'{}')) THEN
          RAISE EXCEPTION 'invoice administration denied' USING ERRCODE='42501';
        END IF;
        RETURN operator_key;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_invoice_snapshot(target_invoice uuid)
      RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
        SELECT jsonb_build_object(
          'id',i.id,'businessId',i.business_id,'enrollmentId',i.enrollment_id,
          'reference',i.invoice_reference,'packageVersionId',i.package_version_id,
          'currency',i.currency,'amount',i.amount::text,'dueAt',i.due_at,
          'description',i.description,'status',i.status,
          'businessName',b.name,'packageKey',e.package_key,'packageName',e.package_name,
          'packageVersion',e.package_version,'agreementVersion',e.agreement_version,
          'agreedPrice',e.agreed_price::text,'enrollmentStatus',e.status
        ) FROM public.commercial_pilot_invoices i
        JOIN public.businesses b ON b.id=i.business_id
        JOIN public.commercial_pilot_enrollments e ON e.id=i.enrollment_id AND e.business_id=i.business_id
        WHERE i.id=target_invoice
      $$;

      CREATE FUNCTION public.kleva_commercial_invoice_create_as_actor(actor_value text,target_enrollment uuid,reference_value text,due_value timestamptz,description_value text)
      RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE e public.commercial_pilot_enrollments%ROWTYPE; invoice_key uuid;
      BEGIN
        IF actor_value IS NULL OR length(btrim(actor_value)) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'invoice actor invalid' USING ERRCODE='22023'; END IF;
        SELECT * INTO e FROM public.commercial_pilot_enrollments WHERE id=target_enrollment AND status IN ('ACCEPTED','APPROVED','ACTIVE') FOR SHARE;
        IF NOT FOUND OR reference_value !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{2,79}$' OR due_value<=now() OR length(btrim(description_value)) NOT BETWEEN 1 AND 1000 THEN
          RAISE EXCEPTION 'invalid invoice request' USING ERRCODE='22023';
        END IF;
        INSERT INTO public.commercial_pilot_invoices(business_id,enrollment_id,invoice_reference,package_version_id,currency,amount,due_at,description)
          VALUES(e.business_id,e.id,reference_value,e.package_version_id,e.currency,e.agreed_price,due_value,description_value) RETURNING id INTO invoice_key;
        INSERT INTO public.commercial_pilot_audit_events(business_id,enrollment_id,actor,action,affected_record,summary)
          VALUES(e.business_id,e.id,actor_value,'INVOICE_DRAFTED',invoice_key,jsonb_build_object('amount',e.agreed_price::text,'currency',e.currency,'reference',reference_value));
        RETURN invoice_key;
      END $$;

      CREATE FUNCTION public.kleva_commercial_invoice_issue_as_actor(actor_value text,target_invoice uuid)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE i public.commercial_pilot_invoices%ROWTYPE;
      BEGIN
        IF actor_value IS NULL OR length(btrim(actor_value)) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'invoice actor invalid' USING ERRCODE='22023'; END IF;
        SELECT * INTO i FROM public.commercial_pilot_invoices WHERE id=target_invoice FOR UPDATE;
        IF NOT FOUND OR i.status<>'DRAFT' THEN RAISE EXCEPTION 'invoice is not a draft' USING ERRCODE='22023'; END IF;
        UPDATE public.commercial_pilot_invoices SET status='ISSUED',issued_at=now(),issued_by=actor_value,updated_at=now() WHERE id=i.id;
        INSERT INTO public.commercial_pilot_audit_events(business_id,enrollment_id,actor,action,affected_record,summary)
          VALUES(i.business_id,i.enrollment_id,actor_value,'INVOICE_ISSUED',i.id,jsonb_build_object('reference',i.invoice_reference,'amount',i.amount::text,'currency',i.currency));
        RETURN true;
      END $$;

      CREATE OR REPLACE FUNCTION public.kleva_commercial_invoice_create(target_enrollment uuid,reference text,due_at_value timestamptz,description_value text)
      RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        IF NOT pg_has_role(session_user,'kleva_commercial_invoice_manager','member') THEN RAISE EXCEPTION 'commercial invoice permission required' USING ERRCODE='42501'; END IF;
        RETURN public.kleva_commercial_invoice_create_as_actor(session_user::text,target_enrollment,reference,due_at_value,description_value);
      END $$;
      CREATE OR REPLACE FUNCTION public.kleva_commercial_invoice_issue(target_invoice uuid)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        IF NOT pg_has_role(session_user,'kleva_commercial_invoice_manager','member') THEN RAISE EXCEPTION 'commercial invoice permission required' USING ERRCODE='42501'; END IF;
        RETURN public.kleva_commercial_invoice_issue_as_actor(session_user::text,target_invoice);
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_invoices(session_hash text,search_text text,status_filter text,from_value date,to_value date,overdue_only boolean,requested_page integer,page_size integer)
      RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE permissions_value text[]; total_count integer; records jsonb; can_payments boolean;
      BEGIN
        SELECT o.permissions INTO permissions_value FROM public.platform_admin_sessions s JOIN public.platform_admin_operators o ON o.id=s.operator_id
          WHERE session_user::text ~ '^kleva_runtime_' AND s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND o.status='ACTIVE';
        IF session_hash !~ '^[0-9a-f]{64}$' OR NOT ('platform.invoice.read'=ANY(COALESCE(permissions_value,'{}'))) OR
          requested_page IS NULL OR requested_page NOT BETWEEN 1 AND 10000 OR page_size IS NULL OR page_size NOT BETWEEN 1 AND 100 OR
          status_filter IS NULL OR status_filter NOT IN ('ALL','DRAFT','ISSUED','PARTIALLY_PAID','PAID','OVERDUE','VOID') OR overdue_only IS NULL OR
          (search_text IS NOT NULL AND length(search_text)>120) OR (from_value IS NOT NULL AND to_value IS NOT NULL AND from_value>to_value) THEN
          RAISE EXCEPTION 'invoice access denied' USING ERRCODE='42501';
        END IF;
        can_payments:='platform.payment.read'=ANY(permissions_value);
        WITH filtered AS (
          SELECT i.*,b.name AS business_name,e.package_name,e.package_key,e.package_version,
            (i.amount-i.paid_amount)::numeric(14,2) AS outstanding
          FROM public.commercial_pilot_invoices i
          JOIN public.businesses b ON b.id=i.business_id
          JOIN public.commercial_pilot_enrollments e ON e.id=i.enrollment_id AND e.business_id=i.business_id
          WHERE (status_filter='ALL' OR i.status=status_filter)
            AND (search_text IS NULL OR i.invoice_reference ILIKE '%'||search_text||'%' OR b.name ILIKE '%'||search_text||'%')
            AND (from_value IS NULL OR COALESCE(i.issued_at,i.created_at)>=from_value::timestamptz)
            AND (to_value IS NULL OR COALESCE(i.issued_at,i.created_at)<(to_value+1)::timestamptz)
            AND (NOT overdue_only OR (i.status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND i.due_at<now() AND i.paid_amount<i.amount))
        ) SELECT count(*)::integer INTO total_count FROM filtered;
        WITH filtered AS (
          SELECT i.id,i.invoice_reference AS reference,i.business_id,b.name AS business_name,i.enrollment_id,
            e.package_name,e.package_key,e.package_version,i.currency,i.amount::text AS amount,
            CASE WHEN can_payments THEN i.paid_amount::text END AS paid_amount,
            CASE WHEN can_payments THEN (i.amount-i.paid_amount)::numeric(14,2)::text END AS outstanding_amount,
            i.status,i.created_at,i.issued_at,i.due_at
          FROM public.commercial_pilot_invoices i
          JOIN public.businesses b ON b.id=i.business_id
          JOIN public.commercial_pilot_enrollments e ON e.id=i.enrollment_id AND e.business_id=i.business_id
          WHERE (status_filter='ALL' OR i.status=status_filter)
            AND (search_text IS NULL OR i.invoice_reference ILIKE '%'||search_text||'%' OR b.name ILIKE '%'||search_text||'%')
            AND (from_value IS NULL OR COALESCE(i.issued_at,i.created_at)>=from_value::timestamptz)
            AND (to_value IS NULL OR COALESCE(i.issued_at,i.created_at)<(to_value+1)::timestamptz)
            AND (NOT overdue_only OR (i.status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND i.due_at<now() AND i.paid_amount<i.amount))
          ORDER BY COALESCE(i.issued_at,i.created_at) DESC,i.id DESC
          LIMIT page_size OFFSET (requested_page-1)*page_size
        ) SELECT COALESCE(jsonb_agg(to_jsonb(f)),'[]'::jsonb) INTO records FROM filtered f;
        RETURN jsonb_build_object('items',records,'page',requested_page,'pageSize',page_size,'total',total_count,'paymentAmountsVisible',can_payments);
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_invoice_enrollments(session_hash text,search_text text)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE items jsonb;
      BEGIN
        PERFORM public.kleva_platform_admin_invoice_authorize(session_hash,'platform.invoice.create');
        SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.approved_at DESC,x.business_name), '[]'::jsonb) INTO items FROM (
          SELECT e.id AS enrollment_id,e.business_id,b.name AS business_name,e.status,e.package_name,e.package_key,e.package_version,
            e.agreed_price::text AS amount,e.currency,e.agreement_version,e.accepted_at,e.approved_at
          FROM public.commercial_pilot_enrollments e JOIN public.businesses b ON b.id=e.business_id
          WHERE e.status IN ('ACCEPTED','APPROVED','ACTIVE') AND (search_text IS NULL OR b.name ILIKE '%'||search_text||'%' OR e.package_name ILIKE '%'||search_text||'%')
            AND NOT EXISTS(SELECT 1 FROM public.commercial_pilot_invoices i WHERE i.enrollment_id=e.id AND i.status IN ('DRAFT','ISSUED','PARTIALLY_PAID','OVERDUE'))
          ORDER BY e.approved_at DESC,e.id DESC LIMIT 100
        ) x;
        RETURN items;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_invoice_detail(session_hash text,target_invoice uuid)
      RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE permissions_value text[]; result jsonb; payments_value jsonb; audit_value jsonb;
      BEGIN
        SELECT o.permissions INTO permissions_value FROM public.platform_admin_sessions s JOIN public.platform_admin_operators o ON o.id=s.operator_id
          WHERE session_user::text ~ '^kleva_runtime_' AND s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND o.status='ACTIVE';
        IF NOT ('platform.invoice.read'=ANY(COALESCE(permissions_value,'{}'))) THEN RAISE EXCEPTION 'invoice access denied' USING ERRCODE='42501'; END IF;
        SELECT jsonb_build_object('id',i.id,'reference',i.invoice_reference,'businessId',i.business_id,'businessName',b.name,
          'enrollmentId',i.enrollment_id,'enrollmentStatus',e.status,'agreementVersion',e.agreement_version,
          'packageVersionId',i.package_version_id,'packageKey',e.package_key,'packageName',e.package_name,'packageVersion',e.package_version,
          'agreedPrice',e.agreed_price::text,'currency',i.currency,'amount',i.amount::text,
          'paidAmount',CASE WHEN 'platform.payment.read'=ANY(permissions_value) THEN i.paid_amount::text END,
          'outstandingAmount',CASE WHEN 'platform.payment.read'=ANY(permissions_value) THEN (i.amount-i.paid_amount)::numeric(14,2)::text END,
          'status',i.status,'description',i.description,'createdAt',i.created_at,'issuedAt',i.issued_at,'dueAt',i.due_at)
          INTO result FROM public.commercial_pilot_invoices i JOIN public.businesses b ON b.id=i.business_id
          JOIN public.commercial_pilot_enrollments e ON e.id=i.enrollment_id AND e.business_id=i.business_id WHERE i.id=target_invoice;
        IF result IS NULL THEN RAISE EXCEPTION 'invoice not found' USING ERRCODE='P0002'; END IF;
        IF 'platform.payment.read'=ANY(permissions_value) THEN
          SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'reference',p.external_reference,'method',p.method,'amount',p.amount::text,'currency',p.currency,
            'receivedAt',p.received_at,'status',p.status,'confirmedAt',p.confirmed_at,'reversed',p.status='REVERSED') ORDER BY p.received_at DESC,p.id DESC),'[]'::jsonb)
            INTO payments_value FROM public.commercial_pilot_payments p WHERE p.business_id=(result->>'businessId')::uuid AND p.invoice_id=target_invoice;
        ELSE payments_value:=NULL; END IF;
        SELECT COALESCE(jsonb_agg(x.event ORDER BY x.created_at DESC),'[]'::jsonb) INTO audit_value FROM (
          SELECT jsonb_build_object('actor',a.actor,'action',a.action,'summary',a.summary,'createdAt',a.created_at) AS event,a.created_at
            FROM public.commercial_pilot_audit_events a WHERE a.affected_record=target_invoice AND a.action IN ('INVOICE_DRAFTED','INVOICE_ISSUED')
          UNION ALL
          SELECT jsonb_build_object('operatorId',a.actor_operator_id,'actor',a.actor,'action',a.action,'summary',a.summary,'createdAt',a.created_at),a.created_at
            FROM public.platform_admin_audit_events a WHERE a.summary->>'invoiceId'=target_invoice::text
        ) x;
        RETURN result||jsonb_build_object('payments',payments_value,'audit',audit_value);
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_invoice_payment_intents(session_hash text,target_invoice uuid)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE items jsonb;
      BEGIN
        PERFORM public.kleva_platform_admin_invoice_authorize(session_hash,'platform.invoice.read');
        PERFORM public.kleva_platform_admin_invoice_authorize(session_hash,'platform.billing.reconciliation.read');
        SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'invoiceId',p.invoice_id,'provider',p.provider,'providerReference',p.provider_reference,
          'expectedAmountMinor',p.expected_amount_minor::text,'currency',p.currency,'status',p.status,'safeFailureCategory',p.safe_failure_category,
          'providerTransactionId',p.provider_transaction_id,'createdAt',p.created_at,'updatedAt',p.updated_at) ORDER BY p.created_at DESC),'[]'::jsonb)
          INTO items FROM public.billing_payment_intents p JOIN public.commercial_pilot_invoices i ON i.business_id=p.business_id AND i.id=p.invoice_id WHERE i.id=target_invoice;
        RETURN items;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_finance_overview(session_hash text,from_value date,to_value date)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE result jsonb; permissions_value text[];
      BEGIN
        PERFORM public.kleva_platform_admin_invoice_authorize(session_hash,'platform.finance.read');
        SELECT o.permissions INTO permissions_value FROM public.platform_admin_sessions s
          JOIN public.platform_admin_operators o ON o.id=s.operator_id
          WHERE s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND o.status='ACTIVE';
        IF (from_value IS NOT NULL AND to_value IS NOT NULL AND from_value>to_value) OR (to_value IS NOT NULL AND to_value>current_date) THEN
          RAISE EXCEPTION 'finance date range is invalid' USING ERRCODE='22023';
        END IF;
        SELECT jsonb_build_object('from',from_value,'to',to_value,'currencies',jsonb_build_array(jsonb_build_object(
          'currency','NGN',
          'issuedInvoiceValue',(SELECT COALESCE(sum(i.amount),0)::numeric(14,2)::text FROM public.commercial_pilot_invoices i WHERE i.issued_at IS NOT NULL AND (from_value IS NULL OR i.issued_at>=from_value::timestamptz) AND (to_value IS NULL OR i.issued_at<(to_value+1)::timestamptz)),
          'confirmedPayments',(SELECT COALESCE(sum(p.amount),0)::numeric(14,2)::text FROM public.commercial_pilot_payments p WHERE p.status='CONFIRMED' AND (from_value IS NULL OR p.received_at>=from_value::timestamptz) AND (to_value IS NULL OR p.received_at<(to_value+1)::timestamptz)),
          'outstandingBalance',(SELECT COALESCE(sum(i.amount-i.paid_amount),0)::numeric(14,2)::text FROM public.commercial_pilot_invoices i WHERE i.status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND i.issued_at IS NOT NULL AND (from_value IS NULL OR i.issued_at>=from_value::timestamptz) AND (to_value IS NULL OR i.issued_at<(to_value+1)::timestamptz)),
          'overdueOutstanding',(SELECT COALESCE(sum(i.amount-i.paid_amount),0)::numeric(14,2)::text FROM public.commercial_pilot_invoices i WHERE i.status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND i.due_at<now() AND i.issued_at IS NOT NULL AND (from_value IS NULL OR i.issued_at>=from_value::timestamptz) AND (to_value IS NULL OR i.issued_at<(to_value+1)::timestamptz)),
          'draftInvoices',(SELECT count(*) FROM public.commercial_pilot_invoices i WHERE i.status='DRAFT' AND (from_value IS NULL OR i.created_at>=from_value::timestamptz) AND (to_value IS NULL OR i.created_at<(to_value+1)::timestamptz)),
          'issuedUnpaidInvoices',(SELECT count(*) FROM public.commercial_pilot_invoices i WHERE i.status IN ('ISSUED','OVERDUE') AND i.paid_amount=0 AND (from_value IS NULL OR i.issued_at>=from_value::timestamptz) AND (to_value IS NULL OR i.issued_at<(to_value+1)::timestamptz)),
          'fullyPaidInvoices',(SELECT count(*) FROM public.commercial_pilot_invoices i WHERE i.status='PAID' AND (from_value IS NULL OR i.issued_at>=from_value::timestamptz) AND (to_value IS NULL OR i.issued_at<(to_value+1)::timestamptz)),
          'pendingReconciliation',CASE WHEN 'platform.billing.reconciliation.read'=ANY(COALESCE(permissions_value,'{}')) THEN (SELECT count(*) FROM public.billing_payment_intents p WHERE p.status IN ('INITIALIZING','CHECKOUT_READY','PENDING','VERIFIED','UNCERTAIN') AND (from_value IS NULL OR p.created_at>=from_value::timestamptz) AND (to_value IS NULL OR p.created_at<(to_value+1)::timestamptz)) END
        ))) INTO result;
        RETURN jsonb_strip_nulls(result);
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_invoice_issue_context(session_hash text,target_invoice uuid)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE snapshot_value jsonb;
      BEGIN
        PERFORM public.kleva_platform_admin_invoice_authorize(session_hash,'platform.invoice.issue');
        snapshot_value:=public.kleva_platform_admin_invoice_snapshot(target_invoice);
        IF snapshot_value IS NULL OR snapshot_value->>'status'<>'DRAFT' THEN RAISE EXCEPTION 'invoice is not eligible for issue' USING ERRCODE='22023'; END IF;
        RETURN snapshot_value;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_invoice_reauth_start(session_hash text,state_hash text,binding_hash text,oidc_nonce text,pkce_verifier text,target_invoice uuid,snapshot_value jsonb)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE operator_key uuid;
      BEGIN
        IF state_hash !~ '^[0-9a-f]{64}$' OR binding_hash !~ '^[0-9a-f]{64}$' OR oidc_nonce !~ '^[A-Za-z0-9_-]{43}$' OR pkce_verifier !~ '^[A-Za-z0-9_-]{43}$' OR jsonb_typeof(snapshot_value)<>'object' THEN
          RAISE EXCEPTION 'invalid invoice reauthentication attempt' USING ERRCODE='22023';
        END IF;
        operator_key:=public.kleva_platform_admin_invoice_authorize(session_hash,'platform.invoice.issue');
        IF public.kleva_platform_admin_invoice_snapshot(target_invoice) IS DISTINCT FROM snapshot_value OR snapshot_value->>'status'<>'DRAFT' THEN
          RAISE EXCEPTION 'invoice changed before reauthentication' USING ERRCODE='40001';
        END IF;
        DELETE FROM public.platform_admin_invoice_reauth_attempts WHERE expires_at<=now();
        INSERT INTO public.platform_admin_invoice_reauth_attempts(state_digest,binding_digest,operator_id,session_digest,invoice_id,invoice_snapshot,nonce,verifier,expires_at)
          VALUES(state_hash,binding_hash,operator_key,session_hash,target_invoice,snapshot_value,oidc_nonce,pkce_verifier,now()+interval '5 minutes');
        RETURN true;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_invoice_reauth_consume(state_hash text,binding_hash text)
      RETURNS TABLE(nonce text,verifier text,operator_id uuid,session_hash text,invoice_id uuid,invoice_snapshot jsonb,operator_issuer text,operator_subject text)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' THEN RAISE EXCEPTION 'invoice reauthentication denied' USING ERRCODE='42501'; END IF;
        RETURN QUERY DELETE FROM public.platform_admin_invoice_reauth_attempts a USING public.platform_admin_operators o,public.platform_admin_sessions s
          WHERE a.state_digest=state_hash AND a.binding_digest=binding_hash AND a.expires_at>now() AND o.id=a.operator_id AND o.status='ACTIVE'
          AND s.operator_id=o.id AND s.token_digest=a.session_digest AND s.revoked_at IS NULL AND s.expires_at>now()
          RETURNING a.nonce,a.verifier,a.operator_id,a.session_digest::text,a.invoice_id,a.invoice_snapshot,o.issuer,o.subject;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_invoice_proof_issue(proof_hash text,operator_key uuid,session_hash text,target_invoice uuid,snapshot_value jsonb,auth_time_seconds bigint)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        PERFORM public.kleva_platform_admin_invoice_authorize(session_hash,'platform.invoice.issue');
        IF proof_hash !~ '^[0-9a-f]{64}$' OR auth_time_seconds IS NULL OR to_timestamp(auth_time_seconds)<now()-interval '5 minutes' OR to_timestamp(auth_time_seconds)>now()+interval '30 seconds' OR
          NOT EXISTS(SELECT 1 FROM public.platform_admin_sessions s JOIN public.platform_admin_operators o ON o.id=s.operator_id WHERE s.token_digest=session_hash AND s.operator_id=operator_key AND o.status='ACTIVE') OR
          public.kleva_platform_admin_invoice_snapshot(target_invoice) IS DISTINCT FROM snapshot_value OR snapshot_value->>'status'<>'DRAFT' THEN
          RAISE EXCEPTION 'recent invoice authentication is invalid' USING ERRCODE='42501';
        END IF;
        INSERT INTO public.platform_admin_invoice_auth_proofs(proof_digest,operator_id,session_digest,invoice_id,invoice_snapshot,action,auth_time,expires_at)
          VALUES(proof_hash,operator_key,session_hash,target_invoice,snapshot_value,'COMMERCIAL_INVOICE_ISSUE',to_timestamp(auth_time_seconds),now()+interval '2 minutes');
        RETURN true;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_invoice_mutate(session_hash text,action_value text,request_key uuid,payload_hash text,payload_value jsonb,proof_hash text DEFAULT NULL)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE required_permission text; operator_key uuid; actor_value text; prior public.platform_admin_action_receipts%ROWTYPE;
        result_value jsonb; proof public.platform_admin_invoice_auth_proofs%ROWTYPE; invoice_key uuid; current_snapshot jsonb;
      BEGIN
        required_permission:=CASE action_value WHEN 'COMMERCIAL_INVOICE_CREATE' THEN 'platform.invoice.create' WHEN 'COMMERCIAL_INVOICE_ISSUE' THEN 'platform.invoice.issue' ELSE NULL END;
        IF required_permission IS NULL OR request_key IS NULL OR payload_hash !~ '^[0-9a-f]{64}$' OR jsonb_typeof(payload_value)<>'object' THEN RAISE EXCEPTION 'invalid invoice action' USING ERRCODE='22023'; END IF;
        operator_key:=public.kleva_platform_admin_invoice_authorize(session_hash,required_permission); actor_value:='platform_operator:'||operator_key::text;
        INSERT INTO public.platform_admin_action_receipts(operator_id,action,request_id,payload_fingerprint,payload,result)
          VALUES(operator_key,action_value,request_key,payload_hash,payload_value,'{}'::jsonb) ON CONFLICT(operator_id,action,request_id) DO NOTHING;
        SELECT * INTO prior FROM public.platform_admin_action_receipts WHERE operator_id=operator_key AND action=action_value AND request_id=request_key FOR UPDATE;
        IF prior.completed_at IS NOT NULL AND prior.result<>'{}'::jsonb THEN
          IF prior.payload_fingerprint<>payload_hash OR prior.payload<>payload_value THEN RAISE EXCEPTION 'idempotency conflict' USING ERRCODE='23505'; END IF;
          RETURN prior.result;
        END IF;
        IF action_value='COMMERCIAL_INVOICE_CREATE' THEN
          IF (SELECT count(*) FROM jsonb_object_keys(payload_value))<>4 OR payload_value->>'enrollmentId' !~* '^[0-9a-f-]{36}$' OR
            payload_value->>'reference' !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{2,79}$' OR length(btrim(payload_value->>'description')) NOT BETWEEN 1 AND 1000 OR
            (payload_value->>'dueAt')::timestamptz<=now() THEN RAISE EXCEPTION 'invoice creation values invalid' USING ERRCODE='22023'; END IF;
          invoice_key:=public.kleva_commercial_invoice_create_as_actor(actor_value,(payload_value->>'enrollmentId')::uuid,payload_value->>'reference',(payload_value->>'dueAt')::timestamptz,payload_value->>'description');
          current_snapshot:=public.kleva_platform_admin_invoice_snapshot(invoice_key);
          result_value:=jsonb_build_object('invoiceId',invoice_key,'status','DRAFT');
        ELSE
          IF (SELECT count(*) FROM jsonb_object_keys(payload_value))<>2 OR payload_value->>'invoiceId' !~* '^[0-9a-f-]{36}$' OR jsonb_typeof(payload_value->'snapshot')<>'object' THEN
            RAISE EXCEPTION 'invoice issue values invalid' USING ERRCODE='22023';
          END IF;
          invoice_key:=(payload_value->>'invoiceId')::uuid; current_snapshot:=public.kleva_platform_admin_invoice_snapshot(invoice_key);
          IF current_snapshot IS DISTINCT FROM payload_value->'snapshot' OR current_snapshot->>'status'<>'DRAFT' THEN RAISE EXCEPTION 'invoice changed before issue' USING ERRCODE='40001'; END IF;
          SELECT * INTO proof FROM public.platform_admin_invoice_auth_proofs p WHERE p.proof_digest=proof_hash AND p.operator_id=operator_key AND p.session_digest=session_hash AND p.invoice_id=invoice_key AND p.invoice_snapshot=current_snapshot AND p.action='COMMERCIAL_INVOICE_ISSUE' AND p.consumed_at IS NULL AND p.expires_at>now() AND p.auth_time>=now()-interval '5 minutes' AND p.auth_time<=now()+interval '30 seconds' FOR UPDATE;
          IF NOT FOUND THEN RAISE EXCEPTION 'recent invoice authentication required' USING ERRCODE='42501'; END IF;
          PERFORM public.kleva_commercial_invoice_issue_as_actor(actor_value,invoice_key);
          result_value:=jsonb_build_object('invoiceId',invoice_key,'status','ISSUED');
          UPDATE public.platform_admin_invoice_auth_proofs SET consumed_at=now() WHERE proof_digest=proof.proof_digest;
        END IF;
        UPDATE public.platform_admin_action_receipts SET resource_id=invoice_key,result=result_value,completed_at=now()
          WHERE operator_id=operator_key AND action=action_value AND request_id=request_key;
        INSERT INTO public.platform_admin_audit_events(actor_operator_id,actor,action,summary)
          VALUES(operator_key,actor_value,action_value,jsonb_build_object('invoiceId',invoice_key,'businessId',current_snapshot->>'businessId','enrollmentId',current_snapshot->>'enrollmentId','status',result_value->>'status','requestId',request_key));
        RETURN result_value;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_invoice_payments(session_hash text,target_invoice uuid)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE items jsonb;
      BEGIN
        PERFORM public.kleva_platform_admin_invoice_authorize(session_hash,'platform.invoice.read');
        PERFORM public.kleva_platform_admin_invoice_authorize(session_hash,'platform.payment.read');
        SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'reference',p.external_reference,'method',p.method,'amount',p.amount::text,'currency',p.currency,
          'receivedAt',p.received_at,'status',p.status,'confirmedAt',p.confirmed_at,'reversed',p.status='REVERSED') ORDER BY p.received_at DESC,p.id DESC),'[]'::jsonb)
          INTO items FROM public.commercial_pilot_payments p WHERE p.invoice_id=target_invoice;
        RETURN items;
      END $$;

      CREATE OR REPLACE FUNCTION public.kleva_platform_operator_permissions_set(operator_key uuid,permissions_value text[])
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE target public.platform_admin_operators%ROWTYPE; allowed text[]:=ARRAY[
        'platform.overview.read','platform.business.read','platform.commercial.read','platform.finance.read','platform.usage.read','platform.operations.read',
        'platform.audit.read','platform.support.manage','platform.operator.manage','platform.notification.manage','platform.package.read','platform.package.create',
        'platform.package.version.create','platform.package.approve','platform.invoice.read','platform.invoice.create','platform.invoice.issue',
        'platform.payment.read','platform.billing.reconciliation.read'];
      BEGIN
        IF session_user::text !~ '^kleva_migration(_|$)' OR permissions_value IS NULL OR NOT permissions_value <@ allowed OR cardinality(permissions_value)<>(SELECT count(DISTINCT x) FROM unnest(permissions_value) x) THEN
          RAISE EXCEPTION 'invalid operator permission assignment' USING ERRCODE='42501';
        END IF;
        SELECT * INTO target FROM public.platform_admin_operators WHERE id=operator_key AND status='ACTIVE' FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'active operator not found' USING ERRCODE='P0002'; END IF;
        UPDATE public.platform_admin_operators SET permissions=permissions_value,updated_at=now() WHERE id=operator_key;
        UPDATE public.platform_admin_sessions SET revoked_at=now() WHERE operator_id=operator_key AND revoked_at IS NULL;
        INSERT INTO public.platform_admin_audit_events(actor,action,affected_operator_id,summary)
          VALUES(session_user::text,'OPERATOR_PERMISSIONS_UPDATED',operator_key,jsonb_build_object('permissions',permissions_value,'sessionsRevoked',true));
        RETURN true;
      END $$;

      REVOKE ALL ON TABLE public.platform_admin_invoice_reauth_attempts,public.platform_admin_invoice_auth_proofs FROM PUBLIC;
      REVOKE ALL ON FUNCTION public.kleva_platform_operator_permissions_set(uuid,text[]) FROM PUBLIC;
      DO $$ DECLARE role_name text; BEGIN
        FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname ~ '^kleva_migration(_|$)' LOOP
          EXECUTE format('GRANT EXECUTE ON FUNCTION public.kleva_platform_operator_permissions_set(uuid,text[]) TO %I',role_name);
        END LOOP;
      END $$;
      REVOKE ALL ON FUNCTION public.kleva_platform_admin_invoice_authorize(text,text),public.kleva_platform_admin_invoice_snapshot(uuid),
        public.kleva_commercial_invoice_create_as_actor(text,uuid,text,timestamptz,text),public.kleva_commercial_invoice_issue_as_actor(text,uuid),
        public.kleva_platform_admin_invoices(text,text,text,date,date,boolean,integer,integer),public.kleva_platform_admin_invoice_enrollments(text,text),
        public.kleva_platform_admin_invoice_detail(text,uuid),public.kleva_platform_admin_invoice_payment_intents(text,uuid),public.kleva_platform_admin_invoice_payments(text,uuid),
        public.kleva_platform_admin_finance_overview(text,date,date),public.kleva_platform_admin_invoice_issue_context(text,uuid),
        public.kleva_platform_admin_invoice_reauth_start(text,text,text,text,text,uuid,jsonb),public.kleva_platform_admin_invoice_reauth_consume(text,text),
        public.kleva_platform_admin_invoice_proof_issue(text,uuid,text,uuid,jsonb,bigint),public.kleva_platform_admin_invoice_mutate(text,text,uuid,text,jsonb,text) FROM PUBLIC;
      DO $$ DECLARE role_name text; BEGIN
        FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'kleva_runtime_%' LOOP
          EXECUTE format('REVOKE ALL ON TABLE public.platform_admin_invoice_reauth_attempts,public.platform_admin_invoice_auth_proofs FROM %I',role_name);
          EXECUTE format('GRANT EXECUTE ON FUNCTION public.kleva_platform_admin_invoice_authorize(text,text),public.kleva_platform_admin_invoices(text,text,text,date,date,boolean,integer,integer),public.kleva_platform_admin_invoice_enrollments(text,text),public.kleva_platform_admin_invoice_detail(text,uuid),public.kleva_platform_admin_invoice_payment_intents(text,uuid),public.kleva_platform_admin_invoice_payments(text,uuid),public.kleva_platform_admin_finance_overview(text,date,date),public.kleva_platform_admin_invoice_issue_context(text,uuid),public.kleva_platform_admin_invoice_reauth_start(text,text,text,text,text,uuid,jsonb),public.kleva_platform_admin_invoice_reauth_consume(text,text),public.kleva_platform_admin_invoice_proof_issue(text,uuid,text,uuid,jsonb,bigint),public.kleva_platform_admin_invoice_mutate(text,text,uuid,text,jsonb,text) TO %I',role_name);
        END LOOP;
      END $$;
    `);
  }

  async down(r: QueryRunner): Promise<void> {
    const [{ receipts }] = (await r.query(`
      SELECT count(*)::integer AS receipts FROM public.platform_admin_action_receipts
      WHERE action IN ('COMMERCIAL_INVOICE_CREATE','COMMERCIAL_INVOICE_ISSUE')
    `)) as Array<{ receipts: number }>;
    const [{ authState }] = (await r.query(`
      SELECT (SELECT count(*) FROM public.platform_admin_invoice_reauth_attempts)::integer+
             (SELECT count(*) FROM public.platform_admin_invoice_auth_proofs)::integer AS "authState"
    `)) as Array<{ authState: number }>;
    const [{ permissions }] = (await r.query(`
      SELECT count(*)::integer AS permissions FROM public.platform_admin_operators
      WHERE permissions && ARRAY['platform.invoice.read','platform.invoice.create','platform.invoice.issue','platform.payment.read','platform.billing.reconciliation.read']::text[]
    `)) as Array<{ permissions: number }>;
    if (receipts > 0 || authState > 0 || permissions > 0)
      throw new Error(
        'Invoice administration records or permissions exist; preserve billing, authorization and audit history.',
      );

    await r.query(`
      REVOKE ALL ON FUNCTION public.kleva_platform_admin_invoice_authorize(text,text),public.kleva_platform_admin_invoice_snapshot(uuid),
        public.kleva_commercial_invoice_create_as_actor(text,uuid,text,timestamptz,text),public.kleva_commercial_invoice_issue_as_actor(text,uuid),
        public.kleva_platform_admin_invoices(text,text,text,date,date,boolean,integer,integer),public.kleva_platform_admin_invoice_enrollments(text,text),
        public.kleva_platform_admin_invoice_detail(text,uuid),public.kleva_platform_admin_invoice_payment_intents(text,uuid),public.kleva_platform_admin_invoice_payments(text,uuid),
        public.kleva_platform_admin_finance_overview(text,date,date),public.kleva_platform_admin_invoice_issue_context(text,uuid),
        public.kleva_platform_admin_invoice_reauth_start(text,text,text,text,text,uuid,jsonb),public.kleva_platform_admin_invoice_reauth_consume(text,text),
        public.kleva_platform_admin_invoice_proof_issue(text,uuid,text,uuid,jsonb,bigint),public.kleva_platform_admin_invoice_mutate(text,text,uuid,text,jsonb,text) FROM PUBLIC;
      CREATE OR REPLACE FUNCTION public.kleva_commercial_invoice_create(target_enrollment uuid,reference text,due_at_value timestamptz,description_value text)
      RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE e public.commercial_pilot_enrollments%ROWTYPE; invoice_id uuid;
      BEGIN
        IF NOT pg_has_role(session_user,'kleva_commercial_invoice_manager','member') THEN RAISE EXCEPTION 'commercial invoice permission required' USING ERRCODE='42501'; END IF;
        SELECT * INTO e FROM public.commercial_pilot_enrollments WHERE id=target_enrollment AND status IN ('ACCEPTED','APPROVED','ACTIVE') FOR SHARE;
        IF NOT FOUND OR reference !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{2,79}$' OR due_at_value<=now() OR length(btrim(description_value)) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'invalid invoice request' USING ERRCODE='22023'; END IF;
        INSERT INTO public.commercial_pilot_invoices(business_id,enrollment_id,invoice_reference,package_version_id,currency,amount,due_at,description)
          VALUES(e.business_id,e.id,reference,e.package_version_id,e.currency,e.agreed_price,due_at_value,description_value) RETURNING id INTO invoice_id;
        INSERT INTO public.commercial_pilot_audit_events(business_id,enrollment_id,actor,action,affected_record,summary)
          VALUES(e.business_id,e.id,session_user::text,'INVOICE_DRAFTED',invoice_id,jsonb_build_object('amount',e.agreed_price,'currency',e.currency));
        RETURN invoice_id;
      END $$;
      CREATE OR REPLACE FUNCTION public.kleva_commercial_invoice_issue(target_invoice uuid)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE i public.commercial_pilot_invoices%ROWTYPE;
      BEGIN
        IF NOT pg_has_role(session_user,'kleva_commercial_invoice_manager','member') THEN RAISE EXCEPTION 'commercial invoice permission required' USING ERRCODE='42501'; END IF;
        SELECT * INTO i FROM public.commercial_pilot_invoices WHERE id=target_invoice FOR UPDATE;
        IF NOT FOUND OR i.status<>'DRAFT' THEN RAISE EXCEPTION 'invoice is not a draft' USING ERRCODE='22023'; END IF;
        UPDATE public.commercial_pilot_invoices SET status='ISSUED',issued_at=now(),issued_by=session_user::text,updated_at=now() WHERE id=i.id;
        INSERT INTO public.commercial_pilot_audit_events(business_id,enrollment_id,actor,action,affected_record,summary)
          VALUES(i.business_id,i.enrollment_id,session_user::text,'INVOICE_ISSUED',i.id,jsonb_build_object('reference',i.invoice_reference,'amount',i.amount));
        RETURN true;
      END $$;
      CREATE OR REPLACE FUNCTION public.kleva_platform_operator_permissions_set(operator_key uuid,permissions_value text[])
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE target public.platform_admin_operators%ROWTYPE; allowed text[]:=ARRAY[
        'platform.overview.read','platform.business.read','platform.commercial.read','platform.finance.read','platform.usage.read','platform.operations.read',
        'platform.audit.read','platform.support.manage','platform.operator.manage','platform.notification.manage','platform.package.read','platform.package.create',
        'platform.package.version.create','platform.package.approve'];
      BEGIN
        IF session_user::text !~ '^kleva_migration(_|$)' OR permissions_value IS NULL OR NOT permissions_value <@ allowed OR cardinality(permissions_value)<>(SELECT count(DISTINCT x) FROM unnest(permissions_value) x) THEN
          RAISE EXCEPTION 'invalid operator permission assignment' USING ERRCODE='42501';
        END IF;
        SELECT * INTO target FROM public.platform_admin_operators WHERE id=operator_key AND status='ACTIVE' FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'active operator not found' USING ERRCODE='P0002'; END IF;
        UPDATE public.platform_admin_operators SET permissions=permissions_value,updated_at=now() WHERE id=operator_key;
        UPDATE public.platform_admin_sessions SET revoked_at=now() WHERE operator_id=operator_key AND revoked_at IS NULL;
        INSERT INTO public.platform_admin_audit_events(actor,action,affected_operator_id,summary)
          VALUES(session_user::text,'OPERATOR_PERMISSIONS_UPDATED',operator_key,jsonb_build_object('permissions',permissions_value,'sessionsRevoked',true));
        RETURN true;
      END $$;
      DROP FUNCTION public.kleva_platform_admin_invoice_mutate(text,text,uuid,text,jsonb,text);
      DROP FUNCTION public.kleva_platform_admin_invoice_proof_issue(text,uuid,text,uuid,jsonb,bigint);
      DROP FUNCTION public.kleva_platform_admin_invoice_reauth_consume(text,text);
      DROP FUNCTION public.kleva_platform_admin_invoice_reauth_start(text,text,text,text,text,uuid,jsonb);
      DROP FUNCTION public.kleva_platform_admin_invoice_issue_context(text,uuid);
      DROP FUNCTION public.kleva_platform_admin_finance_overview(text,date,date);
      DROP FUNCTION public.kleva_platform_admin_invoice_payments(text,uuid);
      DROP FUNCTION public.kleva_platform_admin_invoice_payment_intents(text,uuid);
      DROP FUNCTION public.kleva_platform_admin_invoice_detail(text,uuid);
      DROP FUNCTION public.kleva_platform_admin_invoice_enrollments(text,text);
      DROP FUNCTION public.kleva_platform_admin_invoices(text,text,text,date,date,boolean,integer,integer);
      DROP FUNCTION public.kleva_commercial_invoice_issue_as_actor(text,uuid);
      DROP FUNCTION public.kleva_commercial_invoice_create_as_actor(text,uuid,text,timestamptz,text);
      DROP FUNCTION public.kleva_platform_admin_invoice_snapshot(uuid);
      DROP FUNCTION public.kleva_platform_admin_invoice_authorize(text,text);
      DROP TABLE public.platform_admin_invoice_auth_proofs;
      DROP TABLE public.platform_admin_invoice_reauth_attempts;
      DROP INDEX public.idx_commercial_audit_invoice;
      DROP INDEX public.idx_billing_payment_intent_invoice_status;
      DROP INDEX public.idx_commercial_invoice_admin_status_due;
      DROP INDEX public.idx_commercial_invoice_admin_issued;
      ALTER TABLE public.platform_admin_action_receipts DROP CONSTRAINT platform_admin_action_receipts_action_check;
      ALTER TABLE public.platform_admin_action_receipts ADD CONSTRAINT platform_admin_action_receipts_action_check
        CHECK(action IN ('PACKAGE_CREATE','PACKAGE_VERSION_CREATE','PACKAGE_APPROVE'));
      ALTER TABLE public.platform_admin_operators DROP CONSTRAINT platform_admin_operators_permissions_check;
      ALTER TABLE public.platform_admin_operators ADD CONSTRAINT platform_admin_operators_permissions_check CHECK (permissions <@ ARRAY[
        'platform.overview.read','platform.business.read','platform.commercial.read','platform.finance.read','platform.usage.read','platform.operations.read','platform.audit.read','platform.support.manage','platform.operator.manage','platform.notification.manage','platform.package.read','platform.package.create','platform.package.version.create','platform.package.approve'
      ]::text[]);
    `);
  }
}
