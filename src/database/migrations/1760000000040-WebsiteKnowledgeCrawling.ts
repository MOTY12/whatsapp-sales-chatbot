import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Tenant-fenced website ownership, authorization, crawl and immutable revision records. */
export class WebsiteKnowledgeCrawling1760000000040 implements MigrationInterface {
  name = 'WebsiteKnowledgeCrawling1760000000040';

  async up(r: QueryRunner): Promise<void> {
    await r.query(`
      CREATE TABLE public.website_knowledge_sources (
        id uuid PRIMARY KEY, business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
        display_name varchar(120) NOT NULL CHECK(length(btrim(display_name)) BETWEEN 1 AND 120),
        origin text NOT NULL, hostname text NOT NULL, verification_method text NOT NULL CHECK(verification_method IN ('DNS_TXT','FILE')),
        verification_digest char(64) NOT NULL CHECK(verification_digest ~ '^[0-9a-f]{64}$'),
        verification_expires_at timestamptz NOT NULL, verification_attempts integer NOT NULL DEFAULT 0 CHECK(verification_attempts BETWEEN 0 AND 5),
        status text NOT NULL DEFAULT 'PENDING_VERIFICATION' CHECK(status IN ('PENDING_VERIFICATION','VERIFIED','AUTHORIZED','FAILED','REVOKED','ARCHIVED')),
        verified_at timestamptz, authorized_at timestamptz, authorization_account_id uuid,
        authorization_version integer NOT NULL DEFAULT 0 CHECK(authorization_version>=0),
        policy_version text, include_paths jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(include_paths)='array'),
        exclude_paths jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(exclude_paths)='array'),
        last_crawl_at timestamptz, last_successful_refresh_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(business_id,id), UNIQUE(business_id,origin)
      );
      CREATE INDEX idx_website_knowledge_sources_business ON public.website_knowledge_sources(business_id,created_at DESC,id);
      CREATE TABLE public.website_knowledge_pages (
        id uuid PRIMARY KEY, business_id uuid NOT NULL, source_id uuid NOT NULL, canonical_url text NOT NULL,
        depth integer NOT NULL DEFAULT 0 CHECK(depth BETWEEN 0 AND 5), selected boolean NOT NULL DEFAULT false,
        status text NOT NULL DEFAULT 'DISCOVERED' CHECK(status IN ('DISCOVERED','QUEUED','CRAWLING','DRAFT','PUBLISHED','FAILED','EXCLUDED')),
        document_id uuid NOT NULL, etag text, last_modified text, last_fetched_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(business_id,id), UNIQUE(business_id,source_id,canonical_url), UNIQUE(business_id,document_id),
        FOREIGN KEY(business_id,source_id) REFERENCES public.website_knowledge_sources(business_id,id) ON DELETE CASCADE,
        FOREIGN KEY(business_id,document_id) REFERENCES public.knowledge_documents(business_id,id)
      );
      CREATE INDEX idx_website_knowledge_pages_pending ON public.website_knowledge_pages(business_id,source_id,status,depth,canonical_url);
      CREATE TABLE public.website_knowledge_revisions (
        id uuid PRIMARY KEY, business_id uuid NOT NULL, source_id uuid NOT NULL, page_id uuid NOT NULL,
        document_revision_id uuid NOT NULL, canonical_url text NOT NULL, title varchar(300) NOT NULL DEFAULT '',
        content_checksum char(64) NOT NULL CHECK(content_checksum ~ '^[0-9a-f]{64}$'),
        extraction_version text NOT NULL, fetched_at timestamptz NOT NULL, http_status integer NOT NULL CHECK(http_status BETWEEN 200 AND 299),
        etag text, last_modified text, content_length integer NOT NULL CHECK(content_length BETWEEN 0 AND 5242880),
        review_status text NOT NULL DEFAULT 'PENDING_REVIEW' CHECK(review_status IN ('PENDING_REVIEW','APPROVED','REJECTED')),
        publication_status text NOT NULL DEFAULT 'DRAFT' CHECK(publication_status IN ('DRAFT','PUBLISHED','UNPUBLISHED')),
        authorization_version integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(business_id,id), UNIQUE(business_id,document_revision_id),
        FOREIGN KEY(business_id,source_id) REFERENCES public.website_knowledge_sources(business_id,id) ON DELETE CASCADE,
        FOREIGN KEY(business_id,page_id) REFERENCES public.website_knowledge_pages(business_id,id) ON DELETE CASCADE,
        FOREIGN KEY(business_id,document_revision_id) REFERENCES public.knowledge_document_revisions(business_id,id)
      );
      CREATE INDEX idx_website_knowledge_revisions_page ON public.website_knowledge_revisions(business_id,page_id,created_at DESC);
      CREATE TABLE public.website_knowledge_runs (
        id uuid PRIMARY KEY, business_id uuid NOT NULL, source_id uuid NOT NULL, idempotency_key uuid NOT NULL,
        mode text NOT NULL CHECK(mode IN ('DISCOVER','CRAWL')), status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','RUNNING','COMPLETED','FAILED')),
        initial_urls jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(initial_urls)='array'), discover_sitemap boolean NOT NULL DEFAULT false,
        pages_processed integer NOT NULL DEFAULT 0, failure_category text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(business_id,id), UNIQUE(business_id,idempotency_key),
        FOREIGN KEY(business_id,source_id) REFERENCES public.website_knowledge_sources(business_id,id) ON DELETE CASCADE
      );
      CREATE INDEX idx_website_knowledge_runs_due ON public.website_knowledge_runs(status,created_at,id);
      CREATE TABLE public.website_knowledge_audit_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL, source_id uuid NOT NULL,
        actor_account_id uuid, action text NOT NULL CHECK(action IN ('SOURCE_CREATED','CHALLENGE_ROTATED','OWNERSHIP_VERIFIED','VERIFICATION_FAILED','CONTENT_AUTHORIZED','PAGE_PUBLISHED','AUTHORIZATION_REVOKED')),
        safe_metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(safe_metadata)='object'), created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_website_knowledge_audit_source ON public.website_knowledge_audit_events(business_id,source_id,created_at DESC,id);
      ALTER TABLE public.website_knowledge_sources ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.website_knowledge_sources FORCE ROW LEVEL SECURITY;
      ALTER TABLE public.website_knowledge_pages ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.website_knowledge_pages FORCE ROW LEVEL SECURITY;
      ALTER TABLE public.website_knowledge_revisions ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.website_knowledge_revisions FORCE ROW LEVEL SECURITY;
      ALTER TABLE public.website_knowledge_runs ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.website_knowledge_runs FORCE ROW LEVEL SECURITY;
      ALTER TABLE public.website_knowledge_audit_events ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.website_knowledge_audit_events FORCE ROW LEVEL SECURITY;
      CREATE POLICY website_knowledge_sources_internal ON public.website_knowledge_sources USING (current_user::text !~ '^kleva_(merchant|identity)_') WITH CHECK (current_user::text !~ '^kleva_(merchant|identity)_');
      CREATE POLICY website_knowledge_pages_internal ON public.website_knowledge_pages USING (current_user::text !~ '^kleva_(merchant|identity)_') WITH CHECK (current_user::text !~ '^kleva_(merchant|identity)_');
      CREATE POLICY website_knowledge_revisions_internal ON public.website_knowledge_revisions USING (current_user::text !~ '^kleva_(merchant|identity)_') WITH CHECK (current_user::text !~ '^kleva_(merchant|identity)_');
      CREATE POLICY website_knowledge_runs_internal ON public.website_knowledge_runs USING (current_user::text !~ '^kleva_(merchant|identity)_') WITH CHECK (current_user::text !~ '^kleva_(merchant|identity)_');
      CREATE POLICY website_knowledge_audit_internal ON public.website_knowledge_audit_events USING (current_user::text !~ '^kleva_(merchant|identity)_') WITH CHECK (current_user::text !~ '^kleva_(merchant|identity)_');
      CREATE FUNCTION public.kleva_website_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'website audit events are immutable' USING ERRCODE='55000'; END $$;
      CREATE TRIGGER website_knowledge_audit_immutable BEFORE UPDATE OR DELETE ON public.website_knowledge_audit_events FOR EACH ROW EXECUTE FUNCTION public.kleva_website_audit_immutable();

      CREATE FUNCTION public.kleva_website_source_create(target_id uuid,target_name text,target_origin text,target_method text,target_digest text)
      RETURNS TABLE(id uuid,display_name text,origin text,verification_method text,status text,created_at timestamptz)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; BEGIN
        IF tenant_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') OR target_id IS NULL OR length(btrim(target_name)) NOT BETWEEN 1 AND 120
          OR target_origin !~ '^https://[^/?#]+$' OR target_method NOT IN ('DNS_TXT','FILE') OR target_digest !~ '^[0-9a-f]{64}$'
        THEN RAISE EXCEPTION 'website source registration denied' USING ERRCODE='22023'; END IF;
        RETURN QUERY INSERT INTO public.website_knowledge_sources(id,business_id,display_name,origin,hostname,verification_method,verification_digest,verification_expires_at)
          VALUES(target_id,tenant_id,btrim(target_name),lower(target_origin),substring(lower(target_origin) from '^https://([^/:]+)'),target_method,target_digest,now()+interval '24 hours')
          RETURNING website_knowledge_sources.id,website_knowledge_sources.display_name::text,website_knowledge_sources.origin,website_knowledge_sources.verification_method,website_knowledge_sources.status,website_knowledge_sources.created_at;
        INSERT INTO public.website_knowledge_audit_events(business_id,source_id,actor_account_id,action)
          VALUES(tenant_id,target_id,public.kleva_session_account(NULLIF(current_setting('kleva.session_digest',true),'')),'SOURCE_CREATED');
      END $$;
      CREATE FUNCTION public.kleva_website_source_verification_info(target_id uuid)
      RETURNS TABLE(id uuid,hostname text,origin text,verification_method text,challenge_digest text)
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        IF public.kleva_current_role() NOT IN ('owner','editor') THEN RAISE EXCEPTION 'website verification denied' USING ERRCODE='42501'; END IF;
        RETURN QUERY SELECT s.id,s.hostname,s.origin,s.verification_method,s.verification_digest::text FROM public.website_knowledge_sources s
          WHERE s.business_id=NULLIF(current_setting('kleva.business_id',true),'')::uuid AND s.id=target_id AND s.status='PENDING_VERIFICATION'
            AND s.verification_expires_at>now() AND s.verification_attempts<5;
      END $$;
      CREATE FUNCTION public.kleva_website_source_challenge_rotate(target_id uuid,target_digest text)
      RETURNS TABLE(origin text,hostname text,verification_method text)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; actor_id uuid; updated_source public.website_knowledge_sources%ROWTYPE; BEGIN
        actor_id:=public.kleva_session_account(NULLIF(current_setting('kleva.session_digest',true),''));
        IF tenant_id IS NULL OR actor_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') OR target_digest !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'website challenge update denied' USING ERRCODE='42501'; END IF;
        UPDATE public.website_knowledge_sources s SET verification_digest=target_digest,verification_attempts=0,verification_expires_at=now()+interval '24 hours',
          status=CASE WHEN s.status='REVOKED' THEN 'PENDING_VERIFICATION' ELSE s.status END,
          verified_at=CASE WHEN s.status='REVOKED' THEN NULL ELSE s.verified_at END,
          authorized_at=CASE WHEN s.status='REVOKED' THEN NULL ELSE s.authorized_at END,
          authorization_account_id=CASE WHEN s.status='REVOKED' THEN NULL ELSE s.authorization_account_id END,
          policy_version=CASE WHEN s.status='REVOKED' THEN NULL ELSE s.policy_version END,
          include_paths=CASE WHEN s.status='REVOKED' THEN '[]'::jsonb ELSE s.include_paths END,
          exclude_paths=CASE WHEN s.status='REVOKED' THEN '[]'::jsonb ELSE s.exclude_paths END,updated_at=now()
          WHERE s.business_id=tenant_id AND s.id=target_id AND s.status IN ('PENDING_VERIFICATION','REVOKED')
          RETURNING s.* INTO updated_source;
        IF NOT FOUND THEN RETURN; END IF;
        INSERT INTO public.website_knowledge_audit_events(business_id,source_id,actor_account_id,action)
          VALUES(tenant_id,target_id,actor_id,'CHALLENGE_ROTATED');
        RETURN QUERY SELECT updated_source.origin,updated_source.hostname,updated_source.verification_method;
      END $$;
      CREATE FUNCTION public.kleva_website_source_verify(target_id uuid,verified boolean,target_digest text)
      RETURNS TABLE(id uuid,status text,verified_at timestamptz)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; actor_id uuid; did_update boolean; did_verify boolean; BEGIN
        IF session_user::text !~ '^kleva_runtime_' OR tenant_id IS NULL OR target_digest !~ '^[0-9a-f]{64}$'
          OR NOT EXISTS(SELECT 1 FROM public.business_members bm JOIN public.businesses b ON b.id=bm."businessId" AND b.status='active'
            WHERE bm."businessId"=tenant_id AND bm."accountId"=public.kleva_session_account(NULLIF(current_setting('kleva.session_digest',true),''))
              AND bm.role IN ('owner','editor') AND bm.status='active')
        THEN RAISE EXCEPTION 'website verification denied' USING ERRCODE='42501'; END IF;
        SELECT bm."accountId" INTO actor_id FROM public.business_members bm
          WHERE bm."businessId"=tenant_id AND bm."accountId"=public.kleva_session_account(NULLIF(current_setting('kleva.session_digest',true),'')) AND bm.status='active' AND bm.role IN ('owner','editor') LIMIT 1;
        UPDATE public.website_knowledge_sources s SET verification_attempts=s.verification_attempts+1,
          status=CASE WHEN verified AND s.verification_digest=target_digest THEN 'VERIFIED' ELSE s.status END,
          verified_at=CASE WHEN verified AND s.verification_digest=target_digest THEN now() ELSE s.verified_at END,updated_at=now()
          WHERE s.business_id=tenant_id AND s.id=target_id AND s.status='PENDING_VERIFICATION' AND s.verification_expires_at>now() AND s.verification_attempts<5
          RETURNING s.id,s.status,s.verified_at INTO id,status,verified_at;
        did_update:=FOUND;
        did_verify:=did_update AND verified AND status='VERIFIED';
        IF did_update THEN
          INSERT INTO public.website_knowledge_audit_events(business_id,source_id,actor_account_id,action,safe_metadata)
            VALUES(tenant_id,target_id,actor_id,CASE WHEN did_verify THEN 'OWNERSHIP_VERIFIED' ELSE 'VERIFICATION_FAILED' END,jsonb_build_object('proofMatched',did_verify));
        END IF;
        IF did_verify THEN RETURN NEXT; END IF;
      END $$;
      CREATE FUNCTION public.kleva_website_source_authorize(target_id uuid,includes jsonb,excludes jsonb,target_policy text)
      RETURNS TABLE(id uuid,status text,authorization_version integer,authorized_at timestamptz)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; actor_id uuid; updated_source public.website_knowledge_sources%ROWTYPE; BEGIN
        actor_id:=public.kleva_session_account(NULLIF(current_setting('kleva.session_digest',true),''));
        IF tenant_id IS NULL OR actor_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') OR NOT EXISTS(SELECT 1 FROM public.business_members bm WHERE bm."businessId"=tenant_id AND bm."accountId"=actor_id AND bm.role=public.kleva_current_role()::text AND bm.status='active') OR jsonb_typeof(includes)<>'array' OR jsonb_array_length(includes)>20 OR jsonb_typeof(excludes)<>'array' OR jsonb_array_length(excludes)>100 OR target_policy<>'WEBSITE_CONTENT_AUTHORIZATION_V1'
          OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(includes) AS item(value) WHERE item.value !~ '^/' OR item.value ~ '^//' OR item.value ~ '[?#[:cntrl:]]' OR item.value ~ '(^|/)[.][.]?(/|$)')
          OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(excludes) AS item(value) WHERE item.value !~ '^/' OR item.value ~ '^//' OR item.value ~ '[?#[:cntrl:]]' OR item.value ~ '(^|/)[.][.]?(/|$)')
        THEN RAISE EXCEPTION 'website authorization denied' USING ERRCODE='42501'; END IF;
        UPDATE public.website_knowledge_sources s SET status='AUTHORIZED',authorization_account_id=actor_id,
          authorization_version=s.authorization_version+1,authorized_at=now(),policy_version=target_policy,include_paths=includes,exclude_paths=excludes,updated_at=now()
          WHERE s.business_id=tenant_id AND s.id=target_id AND s.status='VERIFIED'
          RETURNING s.* INTO updated_source;
        IF NOT FOUND THEN RETURN; END IF;
        INSERT INTO public.website_knowledge_audit_events(business_id,source_id,actor_account_id,action,safe_metadata)
          VALUES(tenant_id,target_id,actor_id,'CONTENT_AUTHORIZED',jsonb_build_object('authorizationVersion',updated_source.authorization_version,'policyVersion',target_policy));
        RETURN QUERY SELECT updated_source.id,updated_source.status,updated_source.authorization_version,updated_source.authorized_at;
      END $$;
      CREATE FUNCTION public.kleva_website_source_list()
      RETURNS TABLE(id uuid,display_name text,origin text,verification_method text,status text,verified_at timestamptz,authorized_at timestamptz,authorization_version integer,last_crawl_at timestamptz,last_successful_refresh_at timestamptz,created_at timestamptz,page_count bigint,published_count bigint)
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; BEGIN
        IF tenant_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') THEN RAISE EXCEPTION 'website knowledge access denied' USING ERRCODE='42501'; END IF;
        RETURN QUERY SELECT s.id,s.display_name::text,s.origin,s.verification_method,s.status,s.verified_at,s.authorized_at,s.authorization_version,s.last_crawl_at,s.last_successful_refresh_at,s.created_at,
          (SELECT count(*) FROM public.website_knowledge_pages p WHERE p.business_id=s.business_id AND p.source_id=s.id),
          (SELECT count(*) FROM public.website_knowledge_pages p JOIN public.knowledge_documents d ON d.business_id=p.business_id AND d.id=p.document_id WHERE p.business_id=s.business_id AND p.source_id=s.id AND d.published_revision_id IS NOT NULL)
          FROM public.website_knowledge_sources s WHERE s.business_id=tenant_id ORDER BY s.created_at DESC LIMIT 100;
      END $$;
      CREATE FUNCTION public.kleva_website_crawl_start(target_key uuid,target_source uuid,target_urls jsonb,target_sitemap boolean,target_mode text,min_refresh_hours integer)
      RETURNS TABLE(id uuid,status text,mode text,created_at timestamptz)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; existing public.website_knowledge_runs%ROWTYPE; new_id uuid:=gen_random_uuid(); source public.website_knowledge_sources%ROWTYPE; BEGIN
        IF tenant_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') OR target_key IS NULL OR jsonb_typeof(target_urls)<>'array' OR jsonb_array_length(target_urls)>20 OR target_mode NOT IN ('DISCOVER','CRAWL') OR min_refresh_hours NOT BETWEEN 1 AND 720 THEN RAISE EXCEPTION 'website crawl request denied' USING ERRCODE='22023'; END IF;
        SELECT * INTO source FROM public.website_knowledge_sources WHERE business_id=tenant_id AND id=target_source AND status='AUTHORIZED' FOR SHARE;
        IF NOT FOUND OR source.authorized_at IS NULL OR source.authorization_version<1 THEN RAISE EXCEPTION 'website source is not authorized' USING ERRCODE='42501'; END IF;
        IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(target_urls) AS item(url) WHERE item.url !~ '^https://' OR split_part(item.url,'/',3)<>replace(source.origin,'https://','')) THEN RAISE EXCEPTION 'crawl URL is outside authorized origin' USING ERRCODE='22023'; END IF;
        IF target_mode='CRAWL' AND (target_sitemap OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(target_urls) AS item(url) WHERE NOT EXISTS(SELECT 1 FROM public.website_knowledge_pages p WHERE p.business_id=tenant_id AND p.source_id=target_source AND p.canonical_url=item.url AND p.selected=true))) THEN
          RAISE EXCEPTION 'crawl requires explicitly selected pages' USING ERRCODE='22023';
        END IF;
        SELECT * INTO existing FROM public.website_knowledge_runs r WHERE r.business_id=tenant_id AND r.idempotency_key=target_key;
        IF FOUND THEN
          IF existing.source_id<>target_source OR existing.mode<>target_mode OR existing.initial_urls<>target_urls OR existing.discover_sitemap<>target_sitemap THEN RAISE EXCEPTION 'website crawl idempotency key conflict' USING ERRCODE='22023'; END IF;
          RETURN QUERY SELECT existing.id,existing.status,existing.mode,existing.created_at; RETURN;
        END IF;
        IF target_mode='CRAWL' AND source.last_successful_refresh_at > now()-make_interval(hours=>min_refresh_hours) THEN RAISE EXCEPTION 'website refresh frequency limit reached' USING ERRCODE='22023'; END IF;
        IF (SELECT count(*) FROM public.website_knowledge_runs r WHERE r.business_id=tenant_id AND r.status IN ('PENDING','RUNNING'))>=3 THEN RAISE EXCEPTION 'website crawl queue limit reached' USING ERRCODE='54000'; END IF;
        INSERT INTO public.website_knowledge_runs(id,business_id,source_id,idempotency_key,mode,initial_urls,discover_sitemap) VALUES(new_id,tenant_id,target_source,target_key,target_mode,target_urls,target_sitemap);
        INSERT INTO public.outbox_operations(id,"businessId",operation,metadata) VALUES(new_id,tenant_id,'knowledge.website.crawl',jsonb_build_object('runId',new_id));
        RETURN QUERY SELECT new_id,'PENDING'::text,target_mode,now();
      END $$;
      CREATE FUNCTION public.kleva_website_crawl_job_read(target_run uuid)
      RETURNS TABLE(run_id uuid,business_id uuid,source_id uuid,origin text,authorization_version integer,include_paths jsonb,exclude_paths jsonb,mode text,initial_urls jsonb,discover_sitemap boolean)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN IF session_user::text !~ '^kleva_runtime_' THEN RAISE EXCEPTION 'website crawl worker role required' USING ERRCODE='42501'; END IF;
        RETURN QUERY UPDATE public.website_knowledge_runs r SET status='RUNNING',updated_at=now() FROM public.website_knowledge_sources s
          WHERE r.id=target_run AND r.status IN ('PENDING','RUNNING','FAILED') AND COALESCE(r.failure_category,'') NOT IN ('AUTHORIZATION_REVOKED','FEATURE_DISABLED')
            AND s.business_id=r.business_id AND s.id=r.source_id AND s.status='AUTHORIZED'
          RETURNING r.id,r.business_id,r.source_id,s.origin,s.authorization_version,s.include_paths,s.exclude_paths,r.mode,r.initial_urls,r.discover_sitemap;
      END $$;
      CREATE FUNCTION public.kleva_website_page_discover(target_run uuid,target_url text,target_depth integer)
      RETURNS TABLE(page_id uuid,document_id uuid,created boolean,selected boolean)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE run_row public.website_knowledge_runs%ROWTYPE; source public.website_knowledge_sources%ROWTYPE; p public.website_knowledge_pages%ROWTYPE; page_uuid uuid:=gen_random_uuid(); doc_uuid uuid:=gen_random_uuid(); BEGIN
        IF session_user::text !~ '^kleva_runtime_' OR target_depth NOT BETWEEN 0 AND 5 OR length(target_url)>2048 THEN RAISE EXCEPTION 'website page discovery denied' USING ERRCODE='42501'; END IF;
        SELECT * INTO run_row FROM public.website_knowledge_runs WHERE id=target_run AND status='RUNNING';
        IF NOT FOUND THEN RETURN; END IF;
        SELECT * INTO source FROM public.website_knowledge_sources WHERE business_id=run_row.business_id AND id=run_row.source_id AND status='AUTHORIZED' AND authorization_version>0;
        IF NOT FOUND OR target_url !~ '^https://' OR split_part(target_url,'/',3)<>replace(source.origin,'https://','') THEN RETURN; END IF;
        SELECT * INTO p FROM public.website_knowledge_pages WHERE business_id=run_row.business_id AND source_id=run_row.source_id AND canonical_url=target_url;
        IF FOUND THEN RETURN QUERY SELECT p.id,p.document_id,false,p.selected; RETURN; END IF;
        INSERT INTO public.knowledge_documents(id,business_id,title,status) VALUES(doc_uuid,run_row.business_id,left(target_url,160),'PROCESSING');
        INSERT INTO public.website_knowledge_pages(id,business_id,source_id,canonical_url,depth,document_id,status) VALUES(page_uuid,run_row.business_id,run_row.source_id,target_url,target_depth,doc_uuid,'DISCOVERED');
        RETURN QUERY SELECT page_uuid,doc_uuid,true,false;
      END $$;
      CREATE FUNCTION public.kleva_website_crawl_queue(target_run uuid)
      RETURNS TABLE(page_id uuid,canonical_url text,depth integer)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE run_row public.website_knowledge_runs%ROWTYPE; BEGIN
        IF session_user::text !~ '^kleva_runtime_' THEN RAISE EXCEPTION 'website crawl worker role required' USING ERRCODE='42501'; END IF;
        SELECT * INTO run_row FROM public.website_knowledge_runs WHERE id=target_run AND status='RUNNING';
        IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.website_knowledge_sources s WHERE s.business_id=run_row.business_id AND s.id=run_row.source_id AND s.status='AUTHORIZED' AND s.authorization_version>0) THEN RETURN; END IF;
        RETURN QUERY SELECT p.id,p.canonical_url,p.depth FROM public.website_knowledge_pages p WHERE p.business_id=run_row.business_id AND p.source_id=run_row.source_id AND p.selected=true AND p.status IN ('DISCOVERED','FAILED','DRAFT','PUBLISHED') ORDER BY p.depth,p.canonical_url LIMIT 100;
      END $$;
      CREATE FUNCTION public.kleva_website_page_save(target_run uuid,target_page uuid,target_title text,target_content text,target_checksum text,target_http integer,target_etag text,target_modified text,target_size integer,target_extraction text)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE run_row public.website_knowledge_runs%ROWTYPE; source public.website_knowledge_sources%ROWTYPE; p public.website_knowledge_pages%ROWTYPE; old_checksum text; rev_id uuid:=gen_random_uuid(); doc_rev uuid:=gen_random_uuid(); revision_no integer; BEGIN
        IF session_user::text !~ '^kleva_runtime_' OR target_title IS NULL OR length(target_title)>300 OR target_content IS NULL OR length(btrim(target_content))<10 OR length(target_content)>50000 OR target_checksum !~ '^[0-9a-f]{64}$' OR target_http NOT BETWEEN 200 AND 299 OR target_size NOT BETWEEN 0 AND 5242880 OR target_extraction<>'website-text-v1' THEN RAISE EXCEPTION 'website page extraction invalid' USING ERRCODE='22023'; END IF;
        SELECT * INTO run_row FROM public.website_knowledge_runs WHERE id=target_run AND status='RUNNING';
        IF NOT FOUND THEN RETURN false; END IF;
        SELECT * INTO source FROM public.website_knowledge_sources WHERE business_id=run_row.business_id AND id=run_row.source_id AND status='AUTHORIZED' AND authorization_version>0 FOR SHARE;
        IF NOT FOUND THEN RETURN false; END IF;
        SELECT * INTO p FROM public.website_knowledge_pages WHERE business_id=run_row.business_id AND source_id=run_row.source_id AND id=target_page AND selected=true AND status IN ('DISCOVERED','FAILED','DRAFT','PUBLISHED') FOR UPDATE;
        IF NOT FOUND THEN RETURN false; END IF;
        SELECT content_checksum INTO old_checksum FROM public.website_knowledge_revisions WHERE business_id=p.business_id AND page_id=p.id ORDER BY created_at DESC LIMIT 1;
        IF old_checksum=target_checksum THEN
          UPDATE public.website_knowledge_pages SET status=CASE WHEN EXISTS(SELECT 1 FROM public.website_knowledge_revisions r WHERE r.business_id=p.business_id AND r.page_id=p.id AND r.content_checksum=target_checksum AND r.publication_status='PUBLISHED') THEN 'PUBLISHED' ELSE 'DRAFT' END,last_fetched_at=now(),etag=left(target_etag,1024),last_modified=left(target_modified,1024),updated_at=now() WHERE id=p.id;
          UPDATE public.website_knowledge_runs SET pages_processed=pages_processed+1,updated_at=now() WHERE id=target_run;
          UPDATE public.website_knowledge_sources SET last_crawl_at=now(),updated_at=now() WHERE id=source.id;
          RETURN true;
        END IF;
        SELECT COALESCE(max(revision),0)+1 INTO revision_no FROM public.knowledge_document_revisions WHERE business_id=p.business_id AND document_id=p.document_id;
        INSERT INTO public.knowledge_document_revisions(id,business_id,document_id,revision,status,object_key,checksum_sha256,size_bytes,page_count)
          VALUES(doc_rev,p.business_id,p.document_id,revision_no,'DRAFT','website-crawl://' || p.id::text || '/' || target_checksum,target_checksum,greatest(1,target_size),1);
        INSERT INTO public.knowledge_document_pages(business_id,document_id,revision_id,page_number,content) VALUES(p.business_id,p.document_id,doc_rev,1,target_content);
        UPDATE public.knowledge_documents SET status=CASE WHEN published_revision_id IS NULL THEN 'DRAFT' ELSE 'PUBLISHED' END,draft_revision_id=doc_rev,updated_at=now() WHERE id=p.document_id AND business_id=p.business_id;
        INSERT INTO public.website_knowledge_revisions(id,business_id,source_id,page_id,document_revision_id,canonical_url,title,content_checksum,extraction_version,fetched_at,http_status,etag,last_modified,content_length,authorization_version)
          VALUES(rev_id,p.business_id,p.source_id,p.id,doc_rev,p.canonical_url,left(COALESCE(target_title,''),300),target_checksum,target_extraction,now(),target_http,left(target_etag,1024),left(target_modified,1024),target_size,source.authorization_version);
        UPDATE public.website_knowledge_pages SET status='DRAFT',last_fetched_at=now(),etag=left(target_etag,1024),last_modified=left(target_modified,1024),updated_at=now() WHERE id=p.id;
        UPDATE public.website_knowledge_runs SET pages_processed=pages_processed+1,updated_at=now() WHERE id=target_run;
        UPDATE public.website_knowledge_sources SET last_crawl_at=now(),updated_at=now() WHERE id=source.id;
        RETURN true;
      END $$;
      CREATE FUNCTION public.kleva_website_crawl_finish(target_run uuid,target_failure text DEFAULT NULL)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE finished public.website_knowledge_runs%ROWTYPE; BEGIN
        IF session_user::text !~ '^kleva_runtime_' OR (target_failure IS NOT NULL AND target_failure !~ '^[A-Z_]{2,50}$') THEN RAISE EXCEPTION 'website crawl update denied' USING ERRCODE='42501'; END IF;
        UPDATE public.website_knowledge_runs SET status=CASE WHEN target_failure IS NULL THEN 'COMPLETED' ELSE 'FAILED' END,failure_category=target_failure,updated_at=now() WHERE id=target_run AND status='RUNNING' RETURNING * INTO finished;
        IF NOT FOUND THEN RETURN false; END IF;
        UPDATE public.website_knowledge_sources SET last_crawl_at=now(),
          last_successful_refresh_at=CASE WHEN target_failure IS NULL AND finished.mode='CRAWL' THEN now() ELSE last_successful_refresh_at END,
          updated_at=now() WHERE business_id=finished.business_id AND id=finished.source_id;
        RETURN true;
      END $$;
      CREATE FUNCTION public.kleva_website_page_list(target_source uuid)
      RETURNS TABLE(id uuid,canonical_url text,depth integer,selected boolean,status text,title text,content_preview text,document_id uuid,document_status text,revision_id uuid,content_checksum text,fetched_at timestamptz,review_status text)
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; BEGIN
        IF tenant_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') THEN RAISE EXCEPTION 'website pages access denied' USING ERRCODE='42501'; END IF;
        RETURN QUERY SELECT p.id,p.canonical_url,p.depth,p.selected,p.status,COALESCE(NULLIF(wr.title,''),d.title)::text,(SELECT left(x.content,600)::text FROM public.knowledge_document_pages x WHERE x.business_id=p.business_id AND x.document_id=p.document_id AND x.revision_id=COALESCE(d.draft_revision_id,d.published_revision_id) ORDER BY x.page_number LIMIT 1),p.document_id,d.status,d.published_revision_id,wr.content_checksum,wr.fetched_at,wr.review_status
          FROM public.website_knowledge_pages p JOIN public.website_knowledge_sources s ON s.business_id=p.business_id AND s.id=p.source_id JOIN public.knowledge_documents d ON d.business_id=p.business_id AND d.id=p.document_id
          LEFT JOIN LATERAL(SELECT r.content_checksum,r.fetched_at,r.title,r.review_status FROM public.website_knowledge_revisions r WHERE r.business_id=p.business_id AND r.page_id=p.id ORDER BY r.created_at DESC LIMIT 1) wr ON true
          WHERE p.business_id=tenant_id AND p.source_id=target_source ORDER BY p.depth,p.canonical_url LIMIT 250;
      END $$;
      CREATE FUNCTION public.kleva_website_page_select(target_source uuid,target_page uuid,target_selected boolean)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; p public.website_knowledge_pages%ROWTYPE; BEGIN
        IF tenant_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') OR NOT EXISTS(SELECT 1 FROM public.website_knowledge_sources WHERE business_id=tenant_id AND id=target_source AND status='AUTHORIZED') THEN RAISE EXCEPTION 'website page selection denied' USING ERRCODE='42501'; END IF;
        SELECT * INTO p FROM public.website_knowledge_pages WHERE business_id=tenant_id AND source_id=target_source AND id=target_page FOR UPDATE;
        IF NOT FOUND THEN RETURN false; END IF;
        IF NOT target_selected AND EXISTS(SELECT 1 FROM public.knowledge_documents d WHERE d.business_id=tenant_id AND d.id=p.document_id AND d.published_revision_id IS NOT NULL) THEN
          PERFORM public.kleva_knowledge_document_unpublish(p.document_id);
          UPDATE public.website_knowledge_revisions SET publication_status='UNPUBLISHED' WHERE business_id=tenant_id AND page_id=p.id AND publication_status='PUBLISHED';
        END IF;
        UPDATE public.website_knowledge_pages SET selected=target_selected,status=CASE WHEN target_selected AND status IN ('DRAFT','EXCLUDED','PUBLISHED') THEN 'DISCOVERED' WHEN NOT target_selected AND status='PUBLISHED' THEN 'DRAFT' WHEN NOT target_selected THEN 'EXCLUDED' ELSE status END,updated_at=now() WHERE business_id=tenant_id AND source_id=target_source AND id=target_page; RETURN FOUND;
      END $$;
      CREATE FUNCTION public.kleva_website_page_publish(target_source uuid,target_page uuid)
      RETURNS TABLE(document_id uuid,revision_id uuid,status text)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; p public.website_knowledge_pages%ROWTYPE; s public.website_knowledge_sources%ROWTYPE; BEGIN
        IF tenant_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') THEN RAISE EXCEPTION 'website publish denied' USING ERRCODE='42501'; END IF;
        SELECT * INTO s FROM public.website_knowledge_sources WHERE business_id=tenant_id AND id=target_source AND status='AUTHORIZED' FOR SHARE;
        IF NOT FOUND THEN RETURN; END IF;
        SELECT * INTO p FROM public.website_knowledge_pages WHERE business_id=tenant_id AND source_id=target_source AND id=target_page AND selected=true FOR UPDATE;
        IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.website_knowledge_revisions r JOIN public.knowledge_documents d ON d.business_id=r.business_id AND d.id=p.document_id AND d.draft_revision_id=r.document_revision_id
          WHERE r.business_id=tenant_id AND r.page_id=p.id AND r.authorization_version=s.authorization_version AND r.review_status='PENDING_REVIEW') THEN RETURN; END IF;
        IF NOT public.kleva_knowledge_document_publish(p.document_id) THEN RETURN; END IF;
        UPDATE public.website_knowledge_revisions SET publication_status='UNPUBLISHED'
          WHERE business_id=tenant_id AND page_id=p.id AND publication_status='PUBLISHED'
            AND document_revision_id<>(SELECT published_revision_id FROM public.knowledge_documents WHERE business_id=tenant_id AND id=p.document_id);
        UPDATE public.website_knowledge_revisions SET review_status='APPROVED',publication_status='PUBLISHED' WHERE business_id=tenant_id AND page_id=p.id AND document_revision_id=(SELECT published_revision_id FROM public.knowledge_documents WHERE business_id=tenant_id AND id=p.document_id);
        UPDATE public.knowledge_documents d SET title=left(COALESCE((SELECT r.title FROM public.website_knowledge_revisions r WHERE r.business_id=tenant_id AND r.page_id=p.id AND r.document_revision_id=d.published_revision_id),d.title),160)
          WHERE d.business_id=tenant_id AND d.id=p.document_id;
        UPDATE public.website_knowledge_pages SET status='PUBLISHED',updated_at=now() WHERE id=p.id;
        INSERT INTO public.website_knowledge_audit_events(business_id,source_id,actor_account_id,action,safe_metadata)
          VALUES(tenant_id,target_source,public.kleva_session_account(NULLIF(current_setting('kleva.session_digest',true),'')),'PAGE_PUBLISHED',jsonb_build_object('pageId',p.id));
        RETURN QUERY SELECT p.document_id,d.published_revision_id,'PUBLISHED'::text FROM public.knowledge_documents d WHERE d.business_id=tenant_id AND d.id=p.document_id;
      END $$;
      CREATE FUNCTION public.kleva_website_source_revoke(target_source uuid)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; BEGIN
        IF tenant_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') THEN RAISE EXCEPTION 'website revocation denied' USING ERRCODE='42501'; END IF;
        UPDATE public.website_knowledge_sources SET status='REVOKED',authorization_version=authorization_version+1,updated_at=now() WHERE business_id=tenant_id AND id=target_source AND status<>'REVOKED';
        IF NOT FOUND THEN RETURN false; END IF;
        UPDATE public.knowledge_documents d SET published_revision_id=NULL,status=CASE WHEN d.draft_revision_id IS NULL THEN 'FAILED' ELSE 'DRAFT' END,updated_at=now()
          FROM public.website_knowledge_pages p WHERE p.business_id=tenant_id AND p.source_id=target_source AND d.business_id=p.business_id AND d.id=p.document_id;
        UPDATE public.website_knowledge_revisions SET publication_status='UNPUBLISHED' WHERE business_id=tenant_id AND source_id=target_source AND publication_status='PUBLISHED';
        UPDATE public.website_knowledge_pages SET status=CASE WHEN status='PUBLISHED' THEN 'DRAFT' ELSE status END,updated_at=now() WHERE business_id=tenant_id AND source_id=target_source;
        UPDATE public.website_knowledge_runs SET status='FAILED',failure_category='AUTHORIZATION_REVOKED',updated_at=now() WHERE business_id=tenant_id AND source_id=target_source AND status IN ('PENDING','RUNNING');
        INSERT INTO public.website_knowledge_audit_events(business_id,source_id,actor_account_id,action)
          VALUES(tenant_id,target_source,public.kleva_session_account(NULLIF(current_setting('kleva.session_digest',true),'')),'AUTHORIZATION_REVOKED');
        RETURN true;
      END $$;

      REVOKE ALL ON FUNCTION public.kleva_website_source_create(uuid,text,text,text,text),public.kleva_website_source_verification_info(uuid),public.kleva_website_source_challenge_rotate(uuid,text),public.kleva_website_source_verify(uuid,boolean,text),public.kleva_website_source_authorize(uuid,jsonb,jsonb,text),public.kleva_website_source_list(),public.kleva_website_crawl_start(uuid,uuid,jsonb,boolean,text,integer),public.kleva_website_page_list(uuid),public.kleva_website_page_select(uuid,uuid,boolean),public.kleva_website_page_publish(uuid,uuid),public.kleva_website_source_revoke(uuid) FROM PUBLIC;
      REVOKE ALL ON FUNCTION public.kleva_website_crawl_job_read(uuid),public.kleva_website_page_discover(uuid,text,integer),public.kleva_website_crawl_queue(uuid),public.kleva_website_page_save(uuid,uuid,text,text,text,integer,text,text,integer,text),public.kleva_website_crawl_finish(uuid,text) FROM PUBLIC;
      DO $$ DECLARE role_name text; BEGIN
        FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'kleva_merchant_%' LOOP
          EXECUTE format('GRANT EXECUTE ON FUNCTION public.kleva_website_source_create(uuid,text,text,text,text),public.kleva_website_source_verification_info(uuid),public.kleva_website_source_challenge_rotate(uuid,text),public.kleva_website_source_authorize(uuid,jsonb,jsonb,text),public.kleva_website_source_list(),public.kleva_website_crawl_start(uuid,uuid,jsonb,boolean,text,integer),public.kleva_website_page_list(uuid),public.kleva_website_page_select(uuid,uuid,boolean),public.kleva_website_page_publish(uuid,uuid),public.kleva_website_source_revoke(uuid) TO %I',role_name);
        END LOOP;
        FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'kleva_runtime_%' LOOP
          EXECUTE format('GRANT EXECUTE ON FUNCTION public.kleva_website_source_verify(uuid,boolean,text),public.kleva_website_crawl_job_read(uuid),public.kleva_website_page_discover(uuid,text,integer),public.kleva_website_crawl_queue(uuid),public.kleva_website_page_save(uuid,uuid,text,text,text,integer,text,text,integer,text),public.kleva_website_crawl_finish(uuid,text) TO %I',role_name);
        END LOOP;
      END $$;
    `);
  }

  async down(r: QueryRunner): Promise<void> {
    const [row] = (await r.query(
      `SELECT (SELECT count(*) FROM public.website_knowledge_sources)+(SELECT count(*) FROM public.website_knowledge_pages)+(SELECT count(*) FROM public.website_knowledge_runs)+(SELECT count(*) FROM public.website_knowledge_revisions)+(SELECT count(*) FROM public.website_knowledge_audit_events) AS count`,
    )) as Array<{ count: string }>;
    if (Number(row?.count ?? 0) > 0)
      throw new Error(
        'Website knowledge history exists; preserve it and roll forward instead of reverting.',
      );
    await r.query(`
      DROP TRIGGER website_knowledge_audit_immutable ON public.website_knowledge_audit_events;
      DROP FUNCTION public.kleva_website_audit_immutable();
      DROP FUNCTION public.kleva_website_source_revoke(uuid),public.kleva_website_page_publish(uuid,uuid),public.kleva_website_page_select(uuid,uuid,boolean),public.kleva_website_page_list(uuid),public.kleva_website_crawl_finish(uuid,text),public.kleva_website_page_save(uuid,uuid,text,text,text,integer,text,text,integer,text),public.kleva_website_crawl_queue(uuid),public.kleva_website_page_discover(uuid,text,integer),public.kleva_website_crawl_job_read(uuid),public.kleva_website_crawl_start(uuid,uuid,jsonb,boolean,text,integer),public.kleva_website_source_list(),public.kleva_website_source_authorize(uuid,jsonb,jsonb,text),public.kleva_website_source_verify(uuid,boolean,text),public.kleva_website_source_challenge_rotate(uuid,text),public.kleva_website_source_verification_info(uuid),public.kleva_website_source_create(uuid,text,text,text,text);
      DROP TABLE public.website_knowledge_audit_events,public.website_knowledge_revisions,public.website_knowledge_pages,public.website_knowledge_runs,public.website_knowledge_sources;
    `);
  }
}
