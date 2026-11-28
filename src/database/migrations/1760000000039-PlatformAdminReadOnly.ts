import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Isolated OIDC operator sessions and permission-checked read-only administration. */
export class PlatformAdminReadOnly1760000000039 implements MigrationInterface {
  name = 'PlatformAdminReadOnly1760000000039';

  async up(r: QueryRunner): Promise<void> {
    await r.query(`
      CREATE TABLE public.platform_admin_operators (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        issuer text NOT NULL,
        subject text NOT NULL,
        email text,
        display_name text NOT NULL,
        preset text NOT NULL CHECK (preset IN ('PLATFORM_ADMIN','COMMERCIAL_MANAGER','FINANCE_OFFICER','SUPPORT_OPERATOR','READ_ONLY_AUDITOR')),
        permissions text[] NOT NULL CHECK (permissions <@ ARRAY[
          'platform.overview.read','platform.business.read','platform.commercial.read',
          'platform.finance.read','platform.usage.read','platform.operations.read',
          'platform.audit.read','platform.support.manage','platform.operator.manage',
          'platform.notification.manage'
        ]::text[]),
        status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
        created_by text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        last_login_at timestamptz,
        UNIQUE (issuer,subject)
      );
      CREATE TABLE public.platform_admin_login_attempts (
        state_digest char(64) PRIMARY KEY CHECK (state_digest ~ '^[0-9a-f]{64}$'),
        binding_digest char(64) NOT NULL CHECK (binding_digest ~ '^[0-9a-f]{64}$'),
        nonce text NOT NULL,
        verifier text NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_platform_admin_attempt_expiry ON public.platform_admin_login_attempts(expires_at);
      CREATE TABLE public.platform_admin_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        operator_id uuid NOT NULL REFERENCES public.platform_admin_operators(id) ON DELETE CASCADE,
        token_digest char(64) NOT NULL UNIQUE CHECK (token_digest ~ '^[0-9a-f]{64}$'),
        csrf_digest char(64) NOT NULL CHECK (csrf_digest ~ '^[0-9a-f]{64}$'),
        created_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        CHECK (expires_at > created_at)
      );
      CREATE INDEX idx_platform_admin_session_operator ON public.platform_admin_sessions(operator_id,expires_at);
      CREATE TABLE public.platform_admin_audit_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        actor_operator_id uuid REFERENCES public.platform_admin_operators(id) ON DELETE SET NULL,
        actor text NOT NULL,
        action text NOT NULL,
        affected_operator_id uuid,
        summary jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(summary)='object'),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_platform_admin_audit_created ON public.platform_admin_audit_events(created_at DESC,id DESC);
      CREATE INDEX idx_platform_admin_audit_actor ON public.platform_admin_audit_events(actor_operator_id,created_at DESC);

      CREATE FUNCTION public.kleva_platform_admin_audit_immutable()
      RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
      BEGIN
        RAISE EXCEPTION 'platform administration audit history is immutable' USING ERRCODE='55000';
      END $$;
      CREATE TRIGGER trg_platform_admin_audit_immutable
        BEFORE UPDATE OR DELETE ON public.platform_admin_audit_events
        FOR EACH ROW EXECUTE FUNCTION public.kleva_platform_admin_audit_immutable();

      DO $$ DECLARE t text; BEGIN
        FOREACH t IN ARRAY ARRAY['platform_admin_operators','platform_admin_login_attempts','platform_admin_sessions','platform_admin_audit_events'] LOOP
          EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
          EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
          EXECUTE format('CREATE POLICY %I ON public.%I USING (current_user::text ~ ''^kleva_migration(_|$)'') WITH CHECK (current_user::text ~ ''^kleva_migration(_|$)'')',t||'_migration_only',t);
        END LOOP;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_attempt_create(state_hash text,binding_hash text,oidc_nonce text,pkce_verifier text)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' OR state_hash !~ '^[0-9a-f]{64}$' OR binding_hash !~ '^[0-9a-f]{64}$' THEN
          RAISE EXCEPTION 'platform login unavailable' USING ERRCODE='42501';
        END IF;
        DELETE FROM public.platform_admin_login_attempts WHERE expires_at<=now();
        INSERT INTO public.platform_admin_login_attempts(state_digest,binding_digest,nonce,verifier,expires_at)
        VALUES(state_hash,binding_hash,oidc_nonce,pkce_verifier,now()+interval '10 minutes');
        RETURN true;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_attempt_consume(state_hash text,binding_hash text)
      RETURNS TABLE(nonce text,verifier text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' THEN RAISE EXCEPTION 'platform login unavailable' USING ERRCODE='42501'; END IF;
        RETURN QUERY DELETE FROM public.platform_admin_login_attempts a
          WHERE a.state_digest=state_hash AND a.binding_digest=binding_hash AND a.expires_at>now()
          RETURNING a.nonce,a.verifier;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_session_issue(oidc_issuer text,oidc_subject text,verified_email text,verified_name text,session_hash text,csrf_hash text)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE op public.platform_admin_operators%ROWTYPE; sid uuid;
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' OR session_hash !~ '^[0-9a-f]{64}$' OR csrf_hash !~ '^[0-9a-f]{64}$' THEN
          RAISE EXCEPTION 'platform login unavailable' USING ERRCODE='42501';
        END IF;
        SELECT * INTO op FROM public.platform_admin_operators WHERE issuer=oidc_issuer AND subject=oidc_subject AND status='ACTIVE' FOR UPDATE;
        IF NOT FOUND THEN RETURN NULL; END IF;
        UPDATE public.platform_admin_sessions SET revoked_at=now()
          WHERE operator_id=op.id AND revoked_at IS NULL;
        INSERT INTO public.platform_admin_sessions(operator_id,token_digest,csrf_digest,expires_at)
          VALUES(op.id,session_hash,csrf_hash,now()+interval '8 hours') RETURNING id INTO sid;
        UPDATE public.platform_admin_operators SET last_login_at=now(),updated_at=now(),
          email=COALESCE(verified_email,email),display_name=COALESCE(NULLIF(verified_name,''),display_name)
          WHERE id=op.id;
        INSERT INTO public.platform_admin_audit_events(actor_operator_id,actor,action,summary)
          VALUES(op.id,'operator:'||op.id::text,'LOGIN_SUCCEEDED',jsonb_build_object('sessionId',sid));
        RETURN jsonb_build_object('id',op.id,'email',COALESCE(verified_email,op.email),'displayName',COALESCE(NULLIF(verified_name,''),op.display_name),'preset',op.preset,'permissions',op.permissions,'expiresAt',now()+interval '8 hours');
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_session_read(session_hash text)
      RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE result jsonb;
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' THEN RAISE EXCEPTION 'platform session unavailable' USING ERRCODE='42501'; END IF;
        SELECT jsonb_build_object('id',o.id,'email',o.email,'displayName',o.display_name,'preset',o.preset,'permissions',o.permissions,'expiresAt',s.expires_at)
          INTO result FROM public.platform_admin_sessions s JOIN public.platform_admin_operators o ON o.id=s.operator_id
          WHERE s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND o.status='ACTIVE';
        RETURN result;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_csrf_valid(session_hash text,csrf_hash text)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
        SELECT session_user::text ~ '^kleva_runtime_' AND EXISTS(
          SELECT 1 FROM public.platform_admin_sessions s JOIN public.platform_admin_operators o ON o.id=s.operator_id
          WHERE s.token_digest=session_hash AND s.csrf_digest=csrf_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND o.status='ACTIVE')
      $$;

      CREATE FUNCTION public.kleva_platform_admin_session_revoke(session_hash text,csrf_hash text)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE op_id uuid;
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' THEN RAISE EXCEPTION 'platform session unavailable' USING ERRCODE='42501'; END IF;
        UPDATE public.platform_admin_sessions SET revoked_at=now()
          WHERE token_digest=session_hash AND csrf_digest=csrf_hash AND revoked_at IS NULL AND expires_at>now()
          RETURNING operator_id INTO op_id;
        IF op_id IS NOT NULL THEN
          INSERT INTO public.platform_admin_audit_events(actor_operator_id,actor,action,summary)
            VALUES(op_id,'operator:'||op_id::text,'LOGOUT',jsonb_build_object('sessionRevoked',true));
          RETURN true;
        END IF;
        RETURN false;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_overview(session_hash text)
      RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE perms text[]; result jsonb;
      BEGIN
        SELECT o.permissions INTO perms FROM public.platform_admin_sessions s JOIN public.platform_admin_operators o ON o.id=s.operator_id
          WHERE s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND o.status='ACTIVE';
        IF session_user::text !~ '^kleva_runtime_' OR NOT ('platform.overview.read'=ANY(COALESCE(perms,'{}'))) THEN RAISE EXCEPTION 'platform overview denied' USING ERRCODE='42501'; END IF;
        SELECT jsonb_build_object(
          'totalBusinesses',(SELECT count(*) FROM public.businesses),
          'activeBusinesses',(SELECT count(*) FROM public.businesses WHERE status='active'),
          'activePilots',(SELECT count(*) FROM public.commercial_pilot_enrollments WHERE status='ACTIVE'),
          'pendingOffers',(SELECT count(*) FROM public.commercial_pilot_enrollments WHERE status='OFFERED'),
          'expiringPilots',(SELECT count(*) FROM public.commercial_pilot_enrollments WHERE status='ACTIVE' AND pilot_end_at BETWEEN now() AND now()+interval '30 days'),
          'outstandingInvoices',(SELECT COALESCE(sum(amount-paid_amount),0)::text FROM public.commercial_pilot_invoices WHERE status IN ('ISSUED','PARTIALLY_PAID','OVERDUE')),
          'confirmedCollections',(SELECT COALESCE(sum(amount),0)::text FROM public.commercial_pilot_payments WHERE status='CONFIRMED'),
          'websiteBusinesses',(SELECT count(DISTINCT business_id) FROM public.website_widgets),
          'whatsappConnectedBusinesses',(SELECT count(DISTINCT "businessId") FROM public.channel_connections WHERE provider='whatsapp' AND status='active' AND "verifiedAt" IS NOT NULL)
        ) INTO result;
        IF NOT ('platform.commercial.read'=ANY(perms)) THEN
          result := result - 'activePilots' - 'pendingOffers' - 'expiringPilots';
        END IF;
        IF NOT ('platform.finance.read'=ANY(perms)) THEN
          result := result - 'outstandingInvoices' - 'confirmedCollections';
        END IF;
        RETURN result;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_businesses(session_hash text,search_text text,status_filter text,requested_page integer,page_size integer)
      RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE perms text[]; total_count integer; records jsonb;
      BEGIN
        SELECT o.permissions INTO perms FROM public.platform_admin_sessions s JOIN public.platform_admin_operators o ON o.id=s.operator_id
          WHERE s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND o.status='ACTIVE';
        IF session_user::text !~ '^kleva_runtime_' OR NOT ('platform.business.read'=ANY(COALESCE(perms,'{}'))) OR requested_page<1 OR page_size NOT BETWEEN 1 AND 100
          OR status_filter IS NULL
          OR status_filter NOT IN ('ALL','active','inactive','suspended') THEN RAISE EXCEPTION 'platform business access denied' USING ERRCODE='42501'; END IF;
        WITH filtered AS (
          SELECT b.id,b.name,b.industry,b.status,b."createdAt" AS created_at,
            CASE WHEN 'platform.commercial.read'=ANY(perms) THEN e.package_name END AS package_name,
            CASE WHEN 'platform.commercial.read'=ANY(perms) THEN e.status END AS commercial_status,
            CASE WHEN 'platform.commercial.read'=ANY(perms) THEN e.channels END AS channels,
            EXISTS(SELECT 1 FROM public.website_widgets w WHERE w.business_id=b.id) AS website_configured,
            EXISTS(SELECT 1 FROM public.channel_connections c WHERE c."businessId"=b.id AND c.provider='whatsapp' AND c.status='active' AND c."verifiedAt" IS NOT NULL) AS whatsapp_connected
          FROM public.businesses b
          LEFT JOIN LATERAL (SELECT x.package_name,x.status,x.channels FROM public.commercial_pilot_enrollments x WHERE x.business_id=b.id ORDER BY x.created_at DESC LIMIT 1) e ON true
          WHERE (status_filter='ALL' OR b.status=status_filter)
            AND (search_text IS NULL OR b.name ILIKE '%'||search_text||'%' OR COALESCE(b.industry,'') ILIKE '%'||search_text||'%')
        ) SELECT count(*)::integer INTO total_count FROM filtered;
        WITH filtered AS (
          SELECT b.id,b.name,b.industry,b.status,b."createdAt" AS "createdAt",
            CASE WHEN 'platform.commercial.read'=ANY(perms) THEN e.package_name END AS "packageName",
            CASE WHEN 'platform.commercial.read'=ANY(perms) THEN e.status END AS "commercialStatus",
            CASE WHEN 'platform.commercial.read'=ANY(perms) THEN e.channels END AS channels,
            EXISTS(SELECT 1 FROM public.website_widgets w WHERE w.business_id=b.id) AS "websiteConfigured",
            EXISTS(SELECT 1 FROM public.channel_connections c WHERE c."businessId"=b.id AND c.provider='whatsapp' AND c.status='active' AND c."verifiedAt" IS NOT NULL) AS "whatsappConnected"
          FROM public.businesses b
          LEFT JOIN LATERAL (SELECT x.package_name,x.status,x.channels FROM public.commercial_pilot_enrollments x WHERE x.business_id=b.id ORDER BY x.created_at DESC LIMIT 1) e ON true
          WHERE (status_filter='ALL' OR b.status=status_filter)
            AND (search_text IS NULL OR b.name ILIKE '%'||search_text||'%' OR COALESCE(b.industry,'') ILIKE '%'||search_text||'%')
          ORDER BY b."createdAt" DESC,b.id DESC LIMIT page_size OFFSET (requested_page-1)*page_size
        ) SELECT COALESCE(jsonb_agg(to_jsonb(f)),'[]'::jsonb) INTO records FROM filtered f;
        RETURN jsonb_build_object('items',records,'page',requested_page,'pageSize',page_size,'total',total_count);
      END $$;

      CREATE FUNCTION public.kleva_platform_operator_provision(oidc_issuer text,oidc_subject text,operator_email text,operator_name text,operator_preset text)
      RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE permissions_value text[]; operator_id uuid;
      BEGIN
        IF session_user::text !~ '^kleva_migration(_|$)' THEN RAISE EXCEPTION 'operator provisioning requires migration authority' USING ERRCODE='42501'; END IF;
        IF oidc_issuer IS NULL OR oidc_subject IS NULL OR length(oidc_subject)>255 OR operator_email IS NULL OR length(operator_email)>320
          OR operator_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
          OR operator_name IS NULL OR length(btrim(operator_name)) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'invalid operator identity' USING ERRCODE='22023'; END IF;
        permissions_value:=CASE operator_preset
          WHEN 'PLATFORM_ADMIN' THEN ARRAY['platform.overview.read','platform.business.read','platform.commercial.read','platform.finance.read','platform.usage.read','platform.operations.read','platform.audit.read','platform.support.manage','platform.operator.manage','platform.notification.manage']
          WHEN 'COMMERCIAL_MANAGER' THEN ARRAY['platform.overview.read','platform.business.read','platform.commercial.read','platform.audit.read']
          WHEN 'FINANCE_OFFICER' THEN ARRAY['platform.overview.read','platform.business.read','platform.commercial.read','platform.finance.read','platform.audit.read']
          WHEN 'SUPPORT_OPERATOR' THEN ARRAY['platform.overview.read','platform.business.read','platform.support.manage','platform.audit.read']
          WHEN 'READ_ONLY_AUDITOR' THEN ARRAY['platform.overview.read','platform.business.read','platform.commercial.read','platform.finance.read','platform.usage.read','platform.operations.read','platform.audit.read']
          ELSE NULL END;
        IF permissions_value IS NULL THEN RAISE EXCEPTION 'unknown operator preset' USING ERRCODE='22023'; END IF;
        INSERT INTO public.platform_admin_operators(issuer,subject,email,display_name,preset,permissions,created_by)
          VALUES(oidc_issuer,oidc_subject,operator_email,operator_name,operator_preset,permissions_value,session_user::text) RETURNING id INTO operator_id;
        INSERT INTO public.platform_admin_audit_events(actor,action,affected_operator_id,summary)
          VALUES(session_user::text,'OPERATOR_PROVISIONED',operator_id,jsonb_build_object('preset',operator_preset));
        RETURN operator_id;
      END $$;

      CREATE FUNCTION public.kleva_platform_operator_revoke(operator_id uuid)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE target public.platform_admin_operators%ROWTYPE; remaining integer;
      BEGIN
        IF session_user::text !~ '^kleva_migration(_|$)' THEN RAISE EXCEPTION 'operator revocation requires migration authority' USING ERRCODE='42501'; END IF;
        SELECT * INTO target FROM public.platform_admin_operators WHERE id=operator_id FOR UPDATE;
        IF NOT FOUND OR target.status='REVOKED' THEN RETURN false; END IF;
        IF target.permissions @> ARRAY['platform.operator.manage']::text[] THEN
          SELECT count(*)::integer INTO remaining FROM public.platform_admin_operators WHERE status='ACTIVE' AND permissions @> ARRAY['platform.operator.manage']::text[] AND id<>operator_id;
          IF remaining=0 THEN RAISE EXCEPTION 'cannot revoke last operator administrator' USING ERRCODE='23514'; END IF;
        END IF;
        UPDATE public.platform_admin_operators SET status='REVOKED',updated_at=now() WHERE id=operator_id;
        UPDATE public.platform_admin_sessions SET revoked_at=now() WHERE operator_id=operator_id AND revoked_at IS NULL;
        INSERT INTO public.platform_admin_audit_events(actor,action,affected_operator_id,summary)
          VALUES(session_user::text,'OPERATOR_REVOKED',operator_id,jsonb_build_object('sessionsRevoked',true));
        RETURN true;
      END $$;

      REVOKE ALL ON FUNCTION public.kleva_platform_admin_attempt_create(text,text,text,text),public.kleva_platform_admin_attempt_consume(text,text),public.kleva_platform_admin_session_issue(text,text,text,text,text,text),public.kleva_platform_admin_session_read(text),public.kleva_platform_admin_csrf_valid(text,text),public.kleva_platform_admin_session_revoke(text,text),public.kleva_platform_admin_overview(text),public.kleva_platform_admin_businesses(text,text,text,integer,integer),public.kleva_platform_operator_provision(text,text,text,text,text),public.kleva_platform_operator_revoke(uuid),public.kleva_platform_admin_audit_immutable() FROM PUBLIC;
      REVOKE ALL ON TABLE public.platform_admin_operators,public.platform_admin_login_attempts,public.platform_admin_sessions,public.platform_admin_audit_events FROM PUBLIC;
      DO $$ DECLARE r text; BEGIN
        FOR r IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'kleva_runtime_%' LOOP
          EXECUTE format('REVOKE ALL ON TABLE public.platform_admin_operators,public.platform_admin_login_attempts,public.platform_admin_sessions,public.platform_admin_audit_events FROM %I',r);
          EXECUTE format('GRANT EXECUTE ON FUNCTION public.kleva_platform_admin_attempt_create(text,text,text,text),public.kleva_platform_admin_attempt_consume(text,text),public.kleva_platform_admin_session_issue(text,text,text,text,text,text),public.kleva_platform_admin_session_read(text),public.kleva_platform_admin_csrf_valid(text,text),public.kleva_platform_admin_session_revoke(text,text),public.kleva_platform_admin_overview(text),public.kleva_platform_admin_businesses(text,text,text,integer,integer) TO %I',r);
        END LOOP;
      END $$;
      REVOKE ALL ON FUNCTION public.kleva_platform_operator_provision(text,text,text,text,text),public.kleva_platform_operator_revoke(uuid) FROM PUBLIC;
    `);
  }

  async down(r: QueryRunner): Promise<void> {
    const [row] = (await r.query(
      `SELECT count(*)::integer AS n FROM public.platform_admin_operators`,
    )) as Array<{ n: number }>;
    if (row?.n)
      throw new Error(
        'Platform operator records exist; preserve their identity and audit history.',
      );
    await r.query(`
      REVOKE EXECUTE ON FUNCTION public.kleva_platform_admin_attempt_create(text,text,text,text),public.kleva_platform_admin_attempt_consume(text,text),public.kleva_platform_admin_session_issue(text,text,text,text,text,text),public.kleva_platform_admin_session_read(text),public.kleva_platform_admin_csrf_valid(text,text),public.kleva_platform_admin_session_revoke(text,text),public.kleva_platform_admin_overview(text),public.kleva_platform_admin_businesses(text,text,text,integer,integer),public.kleva_platform_operator_provision(text,text,text,text,text),public.kleva_platform_operator_revoke(uuid) FROM PUBLIC;
      DROP TRIGGER trg_platform_admin_audit_immutable ON public.platform_admin_audit_events;
      DROP FUNCTION public.kleva_platform_admin_audit_immutable();
      DROP FUNCTION public.kleva_platform_operator_revoke(uuid);
      DROP FUNCTION public.kleva_platform_operator_provision(text,text,text,text,text);
      DROP FUNCTION public.kleva_platform_admin_businesses(text,text,text,integer,integer);
      DROP FUNCTION public.kleva_platform_admin_overview(text);
      DROP FUNCTION public.kleva_platform_admin_session_revoke(text,text);
      DROP FUNCTION public.kleva_platform_admin_csrf_valid(text,text);
      DROP FUNCTION public.kleva_platform_admin_session_read(text);
      DROP FUNCTION public.kleva_platform_admin_session_issue(text,text,text,text,text,text);
      DROP FUNCTION public.kleva_platform_admin_attempt_consume(text,text);
      DROP FUNCTION public.kleva_platform_admin_attempt_create(text,text,text,text);
      DROP TABLE public.platform_admin_audit_events,public.platform_admin_sessions,public.platform_admin_login_attempts,public.platform_admin_operators;
    `);
  }
}
