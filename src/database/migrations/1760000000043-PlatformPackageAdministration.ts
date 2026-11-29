import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Narrow, session-bound HTTP write bridge for commercial package administration. */
export class PlatformPackageAdministration1760000000043 implements MigrationInterface {
  name = 'PlatformPackageAdministration1760000000043';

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
          'platform.package.version.create','platform.package.approve'
        ]::text[]);

      CREATE TABLE public.platform_admin_action_receipts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        operator_id uuid NOT NULL REFERENCES public.platform_admin_operators(id) ON DELETE RESTRICT,
        action text NOT NULL CHECK(action IN ('PACKAGE_CREATE','PACKAGE_VERSION_CREATE','PACKAGE_APPROVE')),
        request_id uuid NOT NULL,
        resource_id uuid,
        payload_fingerprint char(64) NOT NULL CHECK(payload_fingerprint ~ '^[0-9a-f]{64}$'),
        payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
        result jsonb NOT NULL CHECK(jsonb_typeof(result)='object'),
        completed_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(operator_id,action,request_id)
      );
      CREATE INDEX idx_platform_package_receipts_resource ON public.platform_admin_action_receipts(resource_id,completed_at DESC);
      CREATE TABLE public.platform_admin_package_reauth_attempts (
        state_digest char(64) PRIMARY KEY CHECK(state_digest ~ '^[0-9a-f]{64}$'),
        binding_digest char(64) NOT NULL CHECK(binding_digest ~ '^[0-9a-f]{64}$'),
        operator_id uuid NOT NULL REFERENCES public.platform_admin_operators(id) ON DELETE CASCADE,
        session_digest char(64) NOT NULL CHECK(session_digest ~ '^[0-9a-f]{64}$'),
        package_id uuid NOT NULL REFERENCES public.commercial_pilot_packages(id) ON DELETE CASCADE,
        version_id uuid NOT NULL REFERENCES public.commercial_pilot_package_versions(id) ON DELETE CASCADE,
        nonce text NOT NULL, verifier text NOT NULL,
        expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_platform_package_reauth_expiry ON public.platform_admin_package_reauth_attempts(expires_at);
      CREATE TABLE public.platform_admin_package_auth_proofs (
        proof_digest char(64) PRIMARY KEY CHECK(proof_digest ~ '^[0-9a-f]{64}$'),
        operator_id uuid NOT NULL REFERENCES public.platform_admin_operators(id) ON DELETE CASCADE,
        session_digest char(64) NOT NULL CHECK(session_digest ~ '^[0-9a-f]{64}$'),
        package_id uuid NOT NULL REFERENCES public.commercial_pilot_packages(id) ON DELETE CASCADE,
        version_id uuid NOT NULL REFERENCES public.commercial_pilot_package_versions(id) ON DELETE CASCADE,
        action text NOT NULL CHECK(action='PACKAGE_APPROVE'),
        auth_time timestamptz NOT NULL,
        expires_at timestamptz NOT NULL,
        consumed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_platform_package_proof_expiry ON public.platform_admin_package_auth_proofs(expires_at) WHERE consumed_at IS NULL;
      ALTER TABLE public.platform_admin_action_receipts ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.platform_admin_action_receipts FORCE ROW LEVEL SECURITY;
      CREATE POLICY platform_admin_package_receipts_migration_only ON public.platform_admin_action_receipts
        USING(current_user::text ~ '^kleva_migration(_|$)') WITH CHECK(current_user::text ~ '^kleva_migration(_|$)');
      ALTER TABLE public.platform_admin_package_reauth_attempts ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.platform_admin_package_reauth_attempts FORCE ROW LEVEL SECURITY;
      CREATE POLICY platform_admin_package_reauth_migration_only ON public.platform_admin_package_reauth_attempts
        USING(current_user::text ~ '^kleva_migration(_|$)') WITH CHECK(current_user::text ~ '^kleva_migration(_|$)');
      ALTER TABLE public.platform_admin_package_auth_proofs ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.platform_admin_package_auth_proofs FORCE ROW LEVEL SECURITY;
      CREATE POLICY platform_admin_package_proofs_migration_only ON public.platform_admin_package_auth_proofs
        USING(current_user::text ~ '^kleva_migration(_|$)') WITH CHECK(current_user::text ~ '^kleva_migration(_|$)');

      CREATE OR REPLACE FUNCTION public.kleva_platform_admin_package_authorize(session_hash text, required_permission text)
      RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE operator_key uuid; session_key uuid; permissions_value text[];
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' OR session_hash !~ '^[0-9a-f]{64}$' OR
          required_permission NOT IN ('platform.package.read','platform.package.create','platform.package.version.create','platform.package.approve') THEN
          RAISE EXCEPTION 'package administration denied' USING ERRCODE='42501';
        END IF;
        SELECT o.id INTO operator_key FROM public.platform_admin_sessions s
          JOIN public.platform_admin_operators o ON o.id=s.operator_id
          WHERE s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND o.status='ACTIVE';
        IF operator_key IS NULL THEN RAISE EXCEPTION 'package administration denied' USING ERRCODE='42501'; END IF;
        SELECT o.permissions INTO permissions_value FROM public.platform_admin_operators o
          WHERE o.id=operator_key AND o.status='ACTIVE' FOR UPDATE;
        SELECT s.id INTO session_key FROM public.platform_admin_sessions s
          WHERE s.operator_id=operator_key AND s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() FOR UPDATE;
        IF session_key IS NULL OR NOT required_permission=ANY(COALESCE(permissions_value,'{}')) THEN
          RAISE EXCEPTION 'package administration denied' USING ERRCODE='42501';
        END IF;
        RETURN operator_key;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_package_reauth_start(session_hash text,state_hash text,binding_hash text,oidc_nonce text,pkce_verifier text,target_package uuid,target_version uuid)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE operator_key uuid;
      BEGIN
        IF state_hash !~ '^[0-9a-f]{64}$' OR binding_hash !~ '^[0-9a-f]{64}$' OR oidc_nonce !~ '^[A-Za-z0-9_-]{43}$' OR pkce_verifier !~ '^[A-Za-z0-9_-]{43}$' THEN RAISE EXCEPTION 'invalid reauthentication attempt' USING ERRCODE='22023'; END IF;
        operator_key:=public.kleva_platform_admin_package_authorize(session_hash,'platform.package.approve');
        IF NOT EXISTS(SELECT 1 FROM public.commercial_pilot_packages p JOIN public.commercial_pilot_package_versions v ON v.package_id=p.id WHERE p.id=target_package AND v.id=target_version AND p.current_version=v.version AND p.status<>'RETIRED' AND v.status='DRAFT') THEN RAISE EXCEPTION 'package version is not eligible' USING ERRCODE='22023'; END IF;
        DELETE FROM public.platform_admin_package_reauth_attempts WHERE expires_at<=now();
        INSERT INTO public.platform_admin_package_reauth_attempts(state_digest,binding_digest,operator_id,session_digest,package_id,version_id,nonce,verifier,expires_at)
          VALUES(state_hash,binding_hash,operator_key,session_hash,target_package,target_version,oidc_nonce,pkce_verifier,now()+interval '5 minutes');
        RETURN true;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_package_reauth_consume(state_hash text,binding_hash text)
      RETURNS TABLE(nonce text,verifier text,operator_id uuid,session_hash text,package_id uuid,version_id uuid,operator_issuer text,operator_subject text)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE attempt public.platform_admin_package_reauth_attempts%ROWTYPE;
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' THEN RAISE EXCEPTION 'reauthentication unavailable' USING ERRCODE='42501'; END IF;
        SELECT a.* INTO attempt FROM public.platform_admin_package_reauth_attempts a WHERE a.state_digest=state_hash AND a.binding_digest=binding_hash AND a.expires_at>now() FOR UPDATE;
        IF NOT FOUND THEN RETURN; END IF;
        DELETE FROM public.platform_admin_package_reauth_attempts a WHERE a.state_digest=attempt.state_digest;
        RETURN QUERY SELECT attempt.nonce,attempt.verifier,attempt.operator_id,attempt.session_digest::text,attempt.package_id,attempt.version_id,o.issuer,o.subject FROM public.platform_admin_operators o WHERE o.id=attempt.operator_id AND o.status='ACTIVE';
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_package_proof_issue(proof_hash text,operator_key uuid,session_hash text,target_package uuid,target_version uuid,auth_time_seconds bigint)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE active_operator uuid;
      BEGIN
        IF proof_hash !~ '^[0-9a-f]{64}$' OR auth_time_seconds IS NULL OR to_timestamp(auth_time_seconds)<now()-interval '5 minutes' OR to_timestamp(auth_time_seconds)>now()+interval '30 seconds' THEN RAISE EXCEPTION 'recent authentication required' USING ERRCODE='42501'; END IF;
        active_operator:=public.kleva_platform_admin_package_authorize(session_hash,'platform.package.approve');
        IF active_operator<>operator_key OR NOT EXISTS(SELECT 1 FROM public.commercial_pilot_packages p JOIN public.commercial_pilot_package_versions v ON v.package_id=p.id WHERE p.id=target_package AND v.id=target_version AND p.current_version=v.version AND p.status<>'RETIRED' AND v.status='DRAFT') THEN RAISE EXCEPTION 'reauthentication binding invalid' USING ERRCODE='42501'; END IF;
        INSERT INTO public.platform_admin_package_auth_proofs(proof_digest,operator_id,session_digest,package_id,version_id,action,auth_time,expires_at)
          VALUES(proof_hash,operator_key,session_hash,target_package,target_version,'PACKAGE_APPROVE',to_timestamp(auth_time_seconds),now()+interval '2 minutes');
        RETURN true;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_packages(session_hash text,search_text text,status_filter text,channel_filter text,requested_page integer,page_size integer)
      RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE perms text[]; records jsonb; total_count integer;
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' OR requested_page NOT BETWEEN 1 AND 10000 OR page_size NOT BETWEEN 1 AND 100 OR
          COALESCE(length(search_text),0)>120 OR status_filter NOT IN ('ALL','DRAFT','ACTIVE','RETIRED') OR channel_filter NOT IN ('ALL','WEBSITE','WHATSAPP') THEN
          RAISE EXCEPTION 'invalid package filters' USING ERRCODE='22023';
        END IF;
        SELECT o.permissions INTO perms FROM public.platform_admin_sessions s JOIN public.platform_admin_operators o ON o.id=s.operator_id
          WHERE s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND o.status='ACTIVE';
        IF NOT ('platform.package.read'=ANY(COALESCE(perms,'{}'))) THEN RAISE EXCEPTION 'package read denied' USING ERRCODE='42501'; END IF;
        WITH filtered AS (
          SELECT p.id,p.package_key,p.status,p.created_at,p.updated_at,v.version,v.id AS version_id,v.name,v.description,
            v.proposed_price::text AS price,v.currency,v.billing_period,v.pilot_days,v.channels,v.allowances,v.per_request_ai_tokens AS "perRequestAiTokens",
            v.support_coverage AS "supportCoverage",v.status AS "versionStatus",v.created_at AS "versionCreatedAt",
            (SELECT a.created_at FROM public.commercial_pilot_audit_events a WHERE a.affected_record=v.id AND a.action='PACKAGE_VERSION_APPROVED' ORDER BY a.created_at DESC LIMIT 1) AS "approvedAt"
          FROM public.commercial_pilot_packages p
          LEFT JOIN public.commercial_pilot_package_versions v ON v.package_id=p.id AND v.version=p.current_version
          WHERE (status_filter='ALL' OR p.status=status_filter)
            AND (channel_filter='ALL' OR channel_filter=ANY(v.channels))
            AND (search_text IS NULL OR p.package_key ILIKE '%'||search_text||'%' OR v.name ILIKE '%'||search_text||'%')
        ) SELECT count(*)::integer INTO total_count FROM filtered;
        WITH filtered AS (
          SELECT p.id,p.package_key,p.status,p.created_at,p.updated_at,v.version,v.id AS "versionId",v.name,v.description,
            v.proposed_price::text AS price,v.currency,v.billing_period AS "billingPeriod",v.pilot_days AS "pilotDays",v.channels,v.allowances,
            v.per_request_ai_tokens AS "perRequestAiTokens",v.support_coverage AS "supportCoverage",v.status AS "versionStatus",v.created_at AS "versionCreatedAt",
            (SELECT a.created_at FROM public.commercial_pilot_audit_events a WHERE a.affected_record=v.id AND a.action='PACKAGE_VERSION_APPROVED' ORDER BY a.created_at DESC LIMIT 1) AS "approvedAt"
          FROM public.commercial_pilot_packages p LEFT JOIN public.commercial_pilot_package_versions v ON v.package_id=p.id AND v.version=p.current_version
          WHERE (status_filter='ALL' OR p.status=status_filter) AND (channel_filter='ALL' OR channel_filter=ANY(v.channels))
            AND (search_text IS NULL OR p.package_key ILIKE '%'||search_text||'%' OR v.name ILIKE '%'||search_text||'%')
          ORDER BY p.updated_at DESC,p.id DESC LIMIT page_size OFFSET (requested_page-1)*page_size
        ) SELECT COALESCE(jsonb_agg(to_jsonb(f)),'[]'::jsonb) INTO records FROM filtered f;
        RETURN jsonb_build_object('items',records,'page',requested_page,'pageSize',page_size,'total',total_count);
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_package_detail(session_hash text, target_package uuid)
      RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE perms text[]; result jsonb;
      BEGIN
        IF session_user::text !~ '^kleva_runtime_' THEN RAISE EXCEPTION 'package read denied' USING ERRCODE='42501'; END IF;
        SELECT o.permissions INTO perms FROM public.platform_admin_sessions s JOIN public.platform_admin_operators o ON o.id=s.operator_id
          WHERE s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND o.status='ACTIVE';
        IF NOT ('platform.package.read'=ANY(COALESCE(perms,'{}'))) THEN RAISE EXCEPTION 'package read denied' USING ERRCODE='42501'; END IF;
        SELECT jsonb_build_object('id',p.id,'packageKey',p.package_key,'status',p.status,'createdAt',p.created_at,'updatedAt',p.updated_at,
          'versions',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'version',v.version,'name',v.name,'description',v.description,'price',v.proposed_price::text,'currency',v.currency,'billingPeriod',v.billing_period,'pilotDays',v.pilot_days,'channels',v.channels,'allowances',v.allowances,'perRequestAiTokens',v.per_request_ai_tokens,'supportCoverage',v.support_coverage,'status',v.status,'createdAt',v.created_at,'approvedAt',(SELECT a.created_at FROM public.commercial_pilot_audit_events a WHERE a.affected_record=v.id AND a.action='PACKAGE_VERSION_APPROVED' ORDER BY a.created_at DESC LIMIT 1)) ORDER BY v.version DESC) FROM public.commercial_pilot_package_versions v WHERE v.package_id=p.id),'[]'::jsonb),
          'audit',COALESCE((SELECT jsonb_agg(jsonb_build_object('operatorId',a.actor_operator_id,'actor',a.actor,'action',a.action,'resourceId',COALESCE(a.summary->>'versionId',a.summary->>'packageId'),'summary',a.summary,'createdAt',a.created_at) ORDER BY a.created_at DESC) FROM public.platform_admin_audit_events a WHERE a.summary->>'packageId'=p.id::text OR a.summary->>'versionId' IN (SELECT v.id::text FROM public.commercial_pilot_package_versions v WHERE v.package_id=p.id)),'[]'::jsonb))
          INTO result FROM public.commercial_pilot_packages p WHERE p.id=target_package;
        IF result IS NULL THEN RAISE EXCEPTION 'package not found' USING ERRCODE='P0002'; END IF;
        RETURN result;
      END $$;

      CREATE FUNCTION public.kleva_commercial_create_package_as_actor(actor_value text,p_key text,p_name text,p_description text,p_price numeric,p_period text,p_days integer,p_channels text[],p_allowances jsonb,p_per_request integer,p_support jsonb)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE package_id uuid; version_id uuid; c public.commercial_pilot_capacity%ROWTYPE;
      BEGIN
        SELECT * INTO c FROM public.commercial_pilot_capacity WHERE singleton FOR UPDATE;
        IF c.max_pilot_days IS NOT NULL AND p_days>c.max_pilot_days THEN RAISE EXCEPTION 'pilot duration exceeds capacity policy' USING ERRCODE='22023'; END IF;
        INSERT INTO public.commercial_pilot_packages(package_key,current_version,status,created_by) VALUES(p_key,0,'DRAFT',actor_value) RETURNING id INTO package_id;
        INSERT INTO public.commercial_pilot_package_versions(package_id,version,name,description,currency,proposed_price,billing_period,pilot_days,channels,allowances,support_coverage,per_request_ai_tokens,status,created_by)
          VALUES(package_id,1,p_name,p_description,'NGN',p_price,p_period,p_days,p_channels,p_allowances,p_support,p_per_request,'DRAFT',actor_value) RETURNING id INTO version_id;
        UPDATE public.commercial_pilot_packages SET current_version=1 WHERE id=package_id;
        INSERT INTO public.commercial_pilot_audit_events(actor,action,affected_record,summary) VALUES(actor_value,'PACKAGE_CREATED',package_id,jsonb_build_object('packageKey',p_key,'version',1));
        RETURN jsonb_build_object('packageId',package_id,'versionId',version_id,'version',1,'status','DRAFT');
      END $$;
      CREATE FUNCTION public.kleva_commercial_package_version_create_as_actor(actor_value text,target_package uuid,p_name text,p_description text,p_price numeric,p_period text,p_days integer,p_channels text[],p_allowances jsonb,p_per_request integer,p_support jsonb)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE p public.commercial_pilot_packages%ROWTYPE; capacity public.commercial_pilot_capacity%ROWTYPE; version_id uuid; next_version integer;
      BEGIN
        SELECT * INTO p FROM public.commercial_pilot_packages WHERE id=target_package AND status<>'RETIRED' FOR UPDATE;
        SELECT * INTO capacity FROM public.commercial_pilot_capacity WHERE singleton FOR SHARE;
        IF p.id IS NULL OR (capacity.max_pilot_days IS NOT NULL AND p_days>capacity.max_pilot_days) THEN RAISE EXCEPTION 'package or capacity unavailable' USING ERRCODE='22023'; END IF;
        next_version:=p.current_version+1;
        INSERT INTO public.commercial_pilot_package_versions(package_id,version,name,description,currency,proposed_price,billing_period,pilot_days,channels,allowances,support_coverage,per_request_ai_tokens,status,created_by)
          VALUES(p.id,next_version,p_name,p_description,'NGN',p_price,p_period,p_days,p_channels,p_allowances,p_support,p_per_request,'DRAFT',actor_value) RETURNING id INTO version_id;
        UPDATE public.commercial_pilot_packages SET current_version=next_version,updated_at=now() WHERE id=p.id;
        INSERT INTO public.commercial_pilot_audit_events(actor,action,affected_record,summary) VALUES(actor_value,'PACKAGE_VERSION_CREATED',version_id,jsonb_build_object('packageKey',p.package_key,'version',next_version));
        RETURN jsonb_build_object('packageId',p.id,'versionId',version_id,'version',next_version,'status','DRAFT');
      END $$;
      CREATE FUNCTION public.kleva_commercial_package_approve_as_actor(actor_value text,target_version uuid)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE v public.commercial_pilot_package_versions%ROWTYPE; p public.commercial_pilot_packages%ROWTYPE;
      BEGIN
        SELECT * INTO v FROM public.commercial_pilot_package_versions WHERE id=target_version FOR UPDATE;
        IF NOT FOUND OR v.status<>'DRAFT' THEN RAISE EXCEPTION 'package version is not a draft' USING ERRCODE='22023'; END IF;
        SELECT * INTO p FROM public.commercial_pilot_packages WHERE id=v.package_id FOR UPDATE;
        IF p.current_version<>v.version OR p.status='RETIRED' THEN RAISE EXCEPTION 'package version is stale' USING ERRCODE='22023'; END IF;
        UPDATE public.commercial_pilot_package_versions SET status='APPROVED' WHERE id=target_version;
        UPDATE public.commercial_pilot_packages SET status='ACTIVE',updated_at=now() WHERE id=p.id;
        INSERT INTO public.commercial_pilot_audit_events(actor,action,affected_record,summary) VALUES(actor_value,'PACKAGE_VERSION_APPROVED',target_version,jsonb_build_object('version',v.version));
        RETURN jsonb_build_object('packageId',p.id,'versionId',v.id,'version',v.version,'status','APPROVED');
      END $$;

      CREATE OR REPLACE FUNCTION public.kleva_commercial_create_package(p_key text,p_name text,p_description text,p_price numeric,p_period text,p_days integer,p_channels text[],p_allowances jsonb,p_per_request integer,p_support jsonb)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        IF NOT pg_has_role(session_user,'kleva_commercial_package_manager','member') THEN RAISE EXCEPTION 'commercial package permission required' USING ERRCODE='42501'; END IF;
        RETURN public.kleva_commercial_create_package_as_actor(session_user::text,p_key,p_name,p_description,p_price,p_period,p_days,p_channels,p_allowances,p_per_request,p_support);
      END $$;
      CREATE OR REPLACE FUNCTION public.kleva_commercial_package_version_create(target_package uuid,p_name text,p_description text,p_price numeric,p_period text,p_days integer,p_channels text[],p_allowances jsonb,p_per_request integer,p_support jsonb)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        IF NOT pg_has_role(session_user,'kleva_commercial_package_manager','member') THEN RAISE EXCEPTION 'commercial package permission required' USING ERRCODE='42501'; END IF;
        RETURN public.kleva_commercial_package_version_create_as_actor(session_user::text,target_package,p_name,p_description,p_price,p_period,p_days,p_channels,p_allowances,p_per_request,p_support);
      END $$;
      CREATE OR REPLACE FUNCTION public.kleva_commercial_package_approve(target_version uuid)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        IF NOT pg_has_role(session_user,'kleva_commercial_package_manager','member') THEN RAISE EXCEPTION 'commercial package permission required' USING ERRCODE='42501'; END IF;
        PERFORM public.kleva_commercial_package_approve_as_actor(session_user::text,target_version); RETURN true;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_package_mutate(session_hash text,action_value text,request_key uuid,payload_hash text,payload_value jsonb,approval_hash text DEFAULT NULL)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE required_permission text; operator_key uuid; prior public.platform_admin_action_receipts%ROWTYPE; result_value jsonb; actor_value text; p_price numeric; approval public.platform_admin_package_auth_proofs%ROWTYPE;
      BEGIN
        required_permission:=CASE action_value WHEN 'PACKAGE_CREATE' THEN 'platform.package.create' WHEN 'PACKAGE_VERSION_CREATE' THEN 'platform.package.version.create' WHEN 'PACKAGE_APPROVE' THEN 'platform.package.approve' ELSE NULL END;
        IF required_permission IS NULL OR request_key IS NULL OR payload_hash !~ '^[0-9a-f]{64}$' OR jsonb_typeof(payload_value)<>'object' THEN RAISE EXCEPTION 'invalid package action' USING ERRCODE='22023'; END IF;
        operator_key:=public.kleva_platform_admin_package_authorize(session_hash,required_permission); actor_value:='platform_operator:'||operator_key::text;
        INSERT INTO public.platform_admin_action_receipts(operator_id,action,request_id,payload_fingerprint,payload,result)
          VALUES(operator_key,action_value,request_key,payload_hash,payload_value,'{}'::jsonb) ON CONFLICT(operator_id,action,request_id) DO NOTHING;
        SELECT * INTO prior FROM public.platform_admin_action_receipts WHERE operator_id=operator_key AND action=action_value AND request_id=request_key FOR UPDATE;
        IF prior.completed_at IS NOT NULL AND prior.result<>'{}'::jsonb THEN
          IF prior.payload_fingerprint<>payload_hash OR prior.payload<>payload_value THEN RAISE EXCEPTION 'idempotency conflict' USING ERRCODE='23505'; END IF;
          RETURN prior.result;
        END IF;
        IF action_value='PACKAGE_APPROVE' THEN
          IF payload_value->>'versionId' IS NULL OR payload_value->>'packageId' IS NULL OR payload_value->>'price' IS DISTINCT FROM '0' THEN RAISE EXCEPTION 'invalid approval payload' USING ERRCODE='22023'; END IF;
          SELECT * INTO approval FROM public.platform_admin_package_auth_proofs pr WHERE pr.proof_digest=approval_hash AND pr.operator_id=operator_key AND pr.session_digest=session_hash AND pr.package_id=(payload_value->>'packageId')::uuid AND pr.version_id=(payload_value->>'versionId')::uuid AND pr.action='PACKAGE_APPROVE' AND pr.consumed_at IS NULL AND pr.expires_at>now() AND pr.auth_time>=now()-interval '5 minutes' AND pr.auth_time<=now()+interval '30 seconds' FOR UPDATE;
          IF NOT FOUND THEN RAISE EXCEPTION 'recent authentication proof is invalid or expired' USING ERRCODE='42501'; END IF;
          IF NOT EXISTS(SELECT 1 FROM public.commercial_pilot_package_versions v WHERE v.id=(payload_value->>'versionId')::uuid AND v.package_id=(payload_value->>'packageId')::uuid) THEN RAISE EXCEPTION 'package version relationship is invalid' USING ERRCODE='22023'; END IF;
        END IF;
        IF payload_value->>'price' !~ '^(0|[1-9][0-9]{0,11})(\\.[0-9]{1,2})?$' THEN RAISE EXCEPTION 'invalid exact price' USING ERRCODE='22023'; END IF;
        p_price:=(payload_value->>'price')::numeric;
        IF action_value='PACKAGE_CREATE' THEN
          result_value:=public.kleva_commercial_create_package_as_actor(actor_value,payload_value->>'packageKey',payload_value->>'name',payload_value->>'description',p_price,payload_value->>'billingPeriod',(payload_value->>'pilotDays')::integer,ARRAY(SELECT jsonb_array_elements_text(payload_value->'channels')),payload_value->'allowances',(payload_value->>'perRequestAiTokens')::integer,payload_value->'supportCoverage');
        ELSIF action_value='PACKAGE_VERSION_CREATE' THEN
          result_value:=public.kleva_commercial_package_version_create_as_actor(actor_value,(payload_value->>'packageId')::uuid,payload_value->>'name',payload_value->>'description',p_price,payload_value->>'billingPeriod',(payload_value->>'pilotDays')::integer,ARRAY(SELECT jsonb_array_elements_text(payload_value->'channels')),payload_value->'allowances',(payload_value->>'perRequestAiTokens')::integer,payload_value->'supportCoverage');
        ELSE
          result_value:=public.kleva_commercial_package_approve_as_actor(actor_value,(payload_value->>'versionId')::uuid);
        END IF;
        UPDATE public.platform_admin_action_receipts SET resource_id=COALESCE(NULLIF(result_value->>'versionId','')::uuid,NULLIF(result_value->>'packageId','')::uuid),result=result_value,completed_at=now()
          WHERE operator_id=operator_key AND action=action_value AND request_id=request_key;
        IF action_value='PACKAGE_APPROVE' THEN UPDATE public.platform_admin_package_auth_proofs SET consumed_at=now() WHERE proof_digest=approval.proof_digest; END IF;
        INSERT INTO public.platform_admin_audit_events(actor_operator_id,actor,action,summary)
          VALUES(operator_key,actor_value,action_value,jsonb_build_object('requestId',request_key,'packageId',result_value->>'packageId','versionId',result_value->>'versionId','version',result_value->>'version','status',result_value->>'status'));
        RETURN result_value;
      END $$;

      CREATE FUNCTION public.kleva_platform_admin_package_audit(session_hash text,target_package uuid)
      RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE perms text[]; result jsonb;
      BEGIN
        SELECT o.permissions INTO perms FROM public.platform_admin_sessions s JOIN public.platform_admin_operators o ON o.id=s.operator_id
          WHERE session_user::text ~ '^kleva_runtime_' AND s.token_digest=session_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND o.status='ACTIVE';
        IF NOT ('platform.package.read'=ANY(COALESCE(perms,'{}'))) THEN RAISE EXCEPTION 'package audit denied' USING ERRCODE='42501'; END IF;
        SELECT COALESCE(jsonb_agg(jsonb_build_object('operatorId',a.actor_operator_id,'actor',a.actor,'action',a.action,'summary',a.summary,'createdAt',a.created_at) ORDER BY a.created_at DESC),'[]'::jsonb)
          INTO result FROM public.platform_admin_audit_events a WHERE a.summary->>'packageId'=target_package::text OR a.summary->>'versionId' IN (SELECT v.id::text FROM public.commercial_pilot_package_versions v WHERE v.package_id=target_package);
        RETURN result;
      END $$;

      CREATE FUNCTION public.kleva_platform_operator_permissions_set(operator_key uuid,permissions_value text[])
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE target public.platform_admin_operators%ROWTYPE; allowed text[]:=ARRAY['platform.overview.read','platform.business.read','platform.commercial.read','platform.finance.read','platform.usage.read','platform.operations.read','platform.audit.read','platform.support.manage','platform.operator.manage','platform.notification.manage','platform.package.read','platform.package.create','platform.package.version.create','platform.package.approve'];
      BEGIN
        IF session_user::text !~ '^kleva_migration(_|$)' OR permissions_value IS NULL OR NOT permissions_value <@ allowed OR cardinality(permissions_value)<>(SELECT count(DISTINCT x) FROM unnest(permissions_value) x) THEN RAISE EXCEPTION 'invalid operator permission assignment' USING ERRCODE='42501'; END IF;
        SELECT * INTO target FROM public.platform_admin_operators WHERE id=operator_key AND status='ACTIVE' FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'active operator not found' USING ERRCODE='P0002'; END IF;
        UPDATE public.platform_admin_operators SET permissions=permissions_value,updated_at=now() WHERE id=operator_key;
        UPDATE public.platform_admin_sessions SET revoked_at=now() WHERE operator_id=operator_key AND revoked_at IS NULL;
        INSERT INTO public.platform_admin_audit_events(actor,action,affected_operator_id,summary) VALUES(session_user::text,'OPERATOR_PERMISSIONS_UPDATED',operator_key,jsonb_build_object('permissions',permissions_value,'sessionsRevoked',true));
        RETURN true;
      END $$;

      REVOKE ALL ON TABLE public.platform_admin_action_receipts,public.platform_admin_package_reauth_attempts,public.platform_admin_package_auth_proofs FROM PUBLIC;
      REVOKE ALL ON FUNCTION public.kleva_platform_admin_package_authorize(text,text),public.kleva_commercial_create_package_as_actor(text,text,text,text,numeric,text,integer,text[],jsonb,integer,jsonb),public.kleva_commercial_package_version_create_as_actor(text,uuid,text,text,numeric,text,integer,text[],jsonb,integer,jsonb),public.kleva_commercial_package_approve_as_actor(text,uuid),public.kleva_platform_admin_package_mutate(text,text,uuid,text,jsonb,text),public.kleva_platform_admin_package_reauth_start(text,text,text,text,text,uuid,uuid),public.kleva_platform_admin_package_reauth_consume(text,text),public.kleva_platform_admin_package_proof_issue(text,uuid,text,uuid,uuid,bigint),public.kleva_platform_operator_permissions_set(uuid,text[]),public.kleva_platform_admin_packages(text,text,text,text,integer,integer),public.kleva_platform_admin_package_detail(text,uuid),public.kleva_platform_admin_package_audit(text,uuid) FROM PUBLIC;
      DO $$ DECLARE r text; BEGIN
        FOR r IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'kleva_runtime_%' LOOP
          EXECUTE format('REVOKE ALL ON TABLE public.platform_admin_action_receipts,public.platform_admin_package_reauth_attempts,public.platform_admin_package_auth_proofs FROM %I',r);
          EXECUTE format('GRANT EXECUTE ON FUNCTION public.kleva_platform_admin_packages(text,text,text,text,integer,integer),public.kleva_platform_admin_package_detail(text,uuid),public.kleva_platform_admin_package_audit(text,uuid),public.kleva_platform_admin_package_mutate(text,text,uuid,text,jsonb,text),public.kleva_platform_admin_package_reauth_start(text,text,text,text,text,uuid,uuid),public.kleva_platform_admin_package_reauth_consume(text,text),public.kleva_platform_admin_package_proof_issue(text,uuid,text,uuid,uuid,bigint) TO %I',r);
        END LOOP;
      END $$;
      DO $$ DECLARE r text; BEGIN
        FOR r IN SELECT rolname FROM pg_roles WHERE rolname ~ '^kleva_migration(_|$)' LOOP
          EXECUTE format('GRANT EXECUTE ON FUNCTION public.kleva_platform_operator_permissions_set(uuid,text[]) TO %I',r);
        END LOOP;
      END $$;
      REVOKE ALL ON FUNCTION public.kleva_platform_operator_permissions_set(uuid,text[]) FROM PUBLIC;
    `);
  }

  async down(r: QueryRunner): Promise<void> {
    const [{ count }] = (await r.query(
      `SELECT count(*)::integer AS count FROM public.platform_admin_action_receipts`,
    )) as Array<{ count: number }>;
    if (count > 0)
      throw new Error(
        'Package administration receipts exist; preserve audit and idempotency history.',
      );
    const [{ attempts }] = (await r.query(
      `SELECT (SELECT count(*) FROM public.platform_admin_package_reauth_attempts)::integer + (SELECT count(*) FROM public.platform_admin_package_auth_proofs)::integer AS attempts`,
    )) as Array<{ attempts: number }>;
    if (attempts > 0)
      throw new Error(
        'Recent-authentication attempts or proofs exist; wait for their expiry before rollback.',
      );
    const [{ assigned }] = (await r.query(
      `SELECT count(*)::integer AS assigned FROM public.platform_admin_operators WHERE permissions && ARRAY['platform.package.read','platform.package.create','platform.package.version.create','platform.package.approve']::text[]`,
    )) as Array<{ assigned: number }>;
    if (assigned > 0)
      throw new Error(
        'Package permissions are assigned; preserve operator authorization state.',
      );
    await r.query(`
      REVOKE EXECUTE ON FUNCTION public.kleva_platform_admin_packages(text,text,text,text,integer,integer),public.kleva_platform_admin_package_detail(text,uuid),public.kleva_platform_admin_package_audit(text,uuid),public.kleva_platform_admin_package_mutate(text,text,uuid,text,jsonb,text),public.kleva_platform_admin_package_reauth_start(text,text,text,text,text,uuid,uuid),public.kleva_platform_admin_package_reauth_consume(text,text),public.kleva_platform_admin_package_proof_issue(text,uuid,text,uuid,uuid,bigint) FROM PUBLIC;
      CREATE OR REPLACE FUNCTION public.kleva_commercial_create_package(p_key text,p_name text,p_description text,p_price numeric,p_period text,p_days integer,p_channels text[],p_allowances jsonb,p_per_request integer,p_support jsonb)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE actor text:=session_user::text; package_id uuid; version_id uuid; c public.commercial_pilot_capacity%ROWTYPE;
      BEGIN
        IF NOT pg_has_role(session_user,'kleva_commercial_package_manager','member') THEN RAISE EXCEPTION 'commercial package permission required' USING ERRCODE='42501'; END IF;
        SELECT * INTO c FROM public.commercial_pilot_capacity WHERE singleton FOR UPDATE;
        IF c.max_pilot_days IS NOT NULL AND p_days>c.max_pilot_days THEN RAISE EXCEPTION 'pilot duration exceeds capacity policy' USING ERRCODE='22023'; END IF;
        INSERT INTO public.commercial_pilot_packages(package_key,current_version,status,created_by) VALUES(p_key,0,'DRAFT',actor) RETURNING id INTO package_id;
        INSERT INTO public.commercial_pilot_package_versions(package_id,version,name,description,currency,proposed_price,billing_period,pilot_days,channels,allowances,support_coverage,per_request_ai_tokens,status,created_by) VALUES(package_id,1,p_name,p_description,'NGN',p_price,p_period,p_days,p_channels,p_allowances,p_support,p_per_request,'DRAFT',actor) RETURNING id INTO version_id;
        UPDATE public.commercial_pilot_packages SET current_version=1 WHERE id=package_id;
        INSERT INTO public.commercial_pilot_audit_events(actor,action,affected_record,summary) VALUES(actor,'PACKAGE_CREATED',package_id,jsonb_build_object('packageKey',p_key,'version',1));
        RETURN jsonb_build_object('packageId',package_id,'versionId',version_id,'version',1,'status','DRAFT');
      END $$;
      CREATE OR REPLACE FUNCTION public.kleva_commercial_package_version_create(target_package uuid,p_name text,p_description text,p_price numeric,p_period text,p_days integer,p_channels text[],p_allowances jsonb,p_per_request integer,p_support jsonb)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE p public.commercial_pilot_packages%ROWTYPE; capacity public.commercial_pilot_capacity%ROWTYPE; version_id uuid; next_version integer;
      BEGIN
        IF NOT pg_has_role(session_user,'kleva_commercial_package_manager','member') THEN RAISE EXCEPTION 'commercial package permission required' USING ERRCODE='42501'; END IF;
        SELECT * INTO p FROM public.commercial_pilot_packages WHERE id=target_package AND status<>'RETIRED' FOR UPDATE;
        SELECT * INTO capacity FROM public.commercial_pilot_capacity WHERE singleton FOR SHARE;
        IF p.id IS NULL OR (capacity.max_pilot_days IS NOT NULL AND p_days>capacity.max_pilot_days) THEN RAISE EXCEPTION 'package or capacity unavailable' USING ERRCODE='22023'; END IF;
        next_version:=p.current_version+1;
        INSERT INTO public.commercial_pilot_package_versions(package_id,version,name,description,currency,proposed_price,billing_period,pilot_days,channels,allowances,support_coverage,per_request_ai_tokens,status,created_by) VALUES(p.id,next_version,p_name,p_description,'NGN',p_price,p_period,p_days,p_channels,p_allowances,p_support,p_per_request,'DRAFT',session_user::text) RETURNING id INTO version_id;
        UPDATE public.commercial_pilot_packages SET current_version=next_version,updated_at=now() WHERE id=p.id;
        INSERT INTO public.commercial_pilot_audit_events(actor,action,affected_record,summary) VALUES(session_user::text,'PACKAGE_VERSION_CREATED',version_id,jsonb_build_object('packageKey',p.package_key,'version',next_version));
        RETURN jsonb_build_object('packageId',p.id,'versionId',version_id,'version',next_version,'status','DRAFT');
      END $$;
      CREATE OR REPLACE FUNCTION public.kleva_commercial_package_approve(target_version uuid)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE v public.commercial_pilot_package_versions%ROWTYPE;
      BEGIN
        IF NOT pg_has_role(session_user,'kleva_commercial_package_manager','member') THEN RAISE EXCEPTION 'commercial package permission required' USING ERRCODE='42501'; END IF;
        SELECT * INTO v FROM public.commercial_pilot_package_versions WHERE id=target_version FOR UPDATE;
        IF NOT FOUND OR v.status<>'DRAFT' THEN RAISE EXCEPTION 'package version is not a draft' USING ERRCODE='22023'; END IF;
        UPDATE public.commercial_pilot_package_versions SET status='APPROVED' WHERE id=target_version;
        UPDATE public.commercial_pilot_packages SET status='ACTIVE',updated_at=now() WHERE id=v.package_id;
        INSERT INTO public.commercial_pilot_audit_events(actor,action,affected_record,summary) VALUES(session_user::text,'PACKAGE_VERSION_APPROVED',target_version,jsonb_build_object('version',v.version));
        RETURN true;
      END $$;
      DROP FUNCTION public.kleva_platform_operator_permissions_set(uuid,text[]);
      DROP FUNCTION public.kleva_platform_admin_package_audit(text,uuid);
      DROP FUNCTION public.kleva_platform_admin_package_mutate(text,text,uuid,text,jsonb,text);
      DROP FUNCTION public.kleva_platform_admin_package_proof_issue(text,uuid,text,uuid,uuid,bigint);
      DROP FUNCTION public.kleva_platform_admin_package_reauth_consume(text,text);
      DROP FUNCTION public.kleva_platform_admin_package_reauth_start(text,text,text,text,text,uuid,uuid);
      DROP FUNCTION public.kleva_commercial_package_approve_as_actor(text,uuid);
      DROP FUNCTION public.kleva_commercial_package_version_create_as_actor(text,uuid,text,text,numeric,text,integer,text[],jsonb,integer,jsonb);
      DROP FUNCTION public.kleva_commercial_create_package_as_actor(text,text,text,text,numeric,text,integer,text[],jsonb,integer,jsonb);
      DROP FUNCTION public.kleva_platform_admin_package_detail(text,uuid);
      DROP FUNCTION public.kleva_platform_admin_packages(text,text,text,text,integer,integer);
      DROP FUNCTION public.kleva_platform_admin_package_authorize(text,text);
      DROP TABLE public.platform_admin_action_receipts;
      DROP TABLE public.platform_admin_package_auth_proofs;
      DROP TABLE public.platform_admin_package_reauth_attempts;
      ALTER TABLE public.platform_admin_operators DROP CONSTRAINT platform_admin_operators_permissions_check;
      ALTER TABLE public.platform_admin_operators ADD CONSTRAINT platform_admin_operators_permissions_check CHECK (permissions <@ ARRAY[
        'platform.overview.read','platform.business.read','platform.commercial.read','platform.finance.read','platform.usage.read','platform.operations.read','platform.audit.read','platform.support.manage','platform.operator.manage','platform.notification.manage'
      ]::text[]);
    `);
  }
}
