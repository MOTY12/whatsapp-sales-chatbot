import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Corrects PL/pgSQL name ambiguities exposed by disposable integration tests. */
export class IntegrationRegressionFixes1760000000042 implements MigrationInterface {
  name = 'IntegrationRegressionFixes1760000000042';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION public.kleva_platform_operator_revoke(operator_id uuid)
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
        UPDATE public.platform_admin_operators SET status='REVOKED',updated_at=now() WHERE id=target.id;
        UPDATE public.platform_admin_sessions AS admin_session SET revoked_at=now()
          WHERE admin_session.operator_id=target.id AND admin_session.revoked_at IS NULL;
        INSERT INTO public.platform_admin_audit_events(actor,action,affected_operator_id,summary)
          VALUES(session_user::text,'OPERATOR_REVOKED',target.id,jsonb_build_object('sessionsRevoked',true));
        RETURN true;
      END $$;
      REVOKE ALL ON FUNCTION public.kleva_platform_operator_revoke(uuid) FROM PUBLIC;

      CREATE OR REPLACE FUNCTION public.kleva_website_crawl_start(target_key uuid,target_source uuid,target_urls jsonb,target_sitemap boolean,target_mode text,min_refresh_hours integer)
      RETURNS TABLE(id uuid,status text,mode text,created_at timestamptz)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid;
        existing public.website_knowledge_runs%ROWTYPE;
        new_id uuid:=gen_random_uuid();
        source public.website_knowledge_sources%ROWTYPE;
      BEGIN
        IF tenant_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') OR target_key IS NULL
          OR jsonb_typeof(target_urls)<>'array' OR jsonb_array_length(target_urls)>20
          OR target_mode NOT IN ('DISCOVER','CRAWL') OR min_refresh_hours NOT BETWEEN 1 AND 720 THEN
          RAISE EXCEPTION 'website crawl request denied' USING ERRCODE='22023';
        END IF;
        SELECT * INTO source FROM public.website_knowledge_sources AS website_source
          WHERE website_source.business_id=tenant_id AND website_source.id=target_source
            AND website_source.status='AUTHORIZED' FOR SHARE;
        IF NOT FOUND OR source.authorized_at IS NULL OR source.authorization_version<1 THEN
          RAISE EXCEPTION 'website source is not authorized' USING ERRCODE='42501';
        END IF;
        IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(target_urls) AS item(url)
          WHERE item.url !~ '^https://' OR split_part(item.url,'/',3)<>replace(source.origin,'https://','')) THEN
          RAISE EXCEPTION 'crawl URL is outside authorized origin' USING ERRCODE='22023';
        END IF;
        IF target_mode='CRAWL' AND (target_sitemap OR EXISTS(
          SELECT 1 FROM jsonb_array_elements_text(target_urls) AS item(url)
          WHERE NOT EXISTS(SELECT 1 FROM public.website_knowledge_pages AS page
            WHERE page.business_id=tenant_id AND page.source_id=target_source
              AND page.canonical_url=item.url AND page.selected=true))) THEN
          RAISE EXCEPTION 'crawl requires explicitly selected pages' USING ERRCODE='22023';
        END IF;
        SELECT run.* INTO existing FROM public.website_knowledge_runs AS run
          WHERE run.business_id=tenant_id AND run.idempotency_key=target_key;
        IF FOUND THEN
          IF existing.source_id<>target_source OR existing.mode<>target_mode
            OR existing.initial_urls<>target_urls OR existing.discover_sitemap<>target_sitemap THEN
            RAISE EXCEPTION 'website crawl idempotency key conflict' USING ERRCODE='22023';
          END IF;
          RETURN QUERY SELECT existing.id,existing.status,existing.mode,existing.created_at;
          RETURN;
        END IF;
        IF target_mode='CRAWL' AND source.last_successful_refresh_at > now()-make_interval(hours=>min_refresh_hours) THEN
          RAISE EXCEPTION 'website refresh frequency limit reached' USING ERRCODE='22023';
        END IF;
        IF (SELECT count(*) FROM public.website_knowledge_runs AS run
          WHERE run.business_id=tenant_id AND run.status IN ('PENDING','RUNNING'))>=3 THEN
          RAISE EXCEPTION 'website crawl queue limit reached' USING ERRCODE='54000';
        END IF;
        INSERT INTO public.website_knowledge_runs(id,business_id,source_id,idempotency_key,mode,initial_urls,discover_sitemap)
          VALUES(new_id,tenant_id,target_source,target_key,target_mode,target_urls,target_sitemap);
        INSERT INTO public.outbox_operations(id,"businessId",operation,metadata)
          VALUES(new_id,tenant_id,'knowledge.website.crawl',jsonb_build_object('runId',new_id));
        RETURN QUERY SELECT new_id,'PENDING'::text,target_mode,now();
      END $$;
      REVOKE ALL ON FUNCTION public.kleva_website_crawl_start(uuid,uuid,jsonb,boolean,text,integer) FROM PUBLIC;

      CREATE OR REPLACE FUNCTION public.kleva_website_page_list(target_source uuid)
      RETURNS TABLE(id uuid,canonical_url text,depth integer,selected boolean,status text,title text,content_preview text,document_id uuid,document_status text,revision_id uuid,content_checksum text,fetched_at timestamptz,review_status text)
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid;
      BEGIN
        IF tenant_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') THEN
          RAISE EXCEPTION 'website pages access denied' USING ERRCODE='42501';
        END IF;
        RETURN QUERY
          SELECT page.id,page.canonical_url,page.depth,page.selected,page.status,
            COALESCE(NULLIF(revision.title,''),document.title)::text,
            (SELECT left(page_content.content,600)::text
             FROM public.knowledge_document_pages AS page_content
             WHERE page_content.business_id=page.business_id
               AND page_content.document_id=page.document_id
               AND page_content.revision_id=COALESCE(document.draft_revision_id,document.published_revision_id)
             ORDER BY page_content.page_number LIMIT 1),
            page.document_id,document.status::text,document.published_revision_id,
            revision.content_checksum::text,revision.fetched_at,revision.review_status
          FROM public.website_knowledge_pages AS page
          JOIN public.website_knowledge_sources AS source
            ON source.business_id=page.business_id AND source.id=page.source_id
          JOIN public.knowledge_documents AS document
            ON document.business_id=page.business_id AND document.id=page.document_id
          LEFT JOIN LATERAL (
            SELECT page_revision.content_checksum,page_revision.fetched_at,page_revision.title,page_revision.review_status
            FROM public.website_knowledge_revisions AS page_revision
            WHERE page_revision.business_id=page.business_id AND page_revision.page_id=page.id
            ORDER BY page_revision.created_at DESC LIMIT 1
          ) AS revision ON true
          WHERE page.business_id=tenant_id AND page.source_id=target_source
          ORDER BY page.depth,page.canonical_url LIMIT 250;
      END $$;
      REVOKE ALL ON FUNCTION public.kleva_website_page_list(uuid) FROM PUBLIC;

      CREATE OR REPLACE FUNCTION public.kleva_website_page_publish(target_source uuid,target_page uuid)
      RETURNS TABLE(document_id uuid,revision_id uuid,status text)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid;
        page_row public.website_knowledge_pages%ROWTYPE;
        source_row public.website_knowledge_sources%ROWTYPE;
      BEGIN
        IF tenant_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') THEN
          RAISE EXCEPTION 'website publish denied' USING ERRCODE='42501';
        END IF;
        SELECT website_source.* INTO source_row
          FROM public.website_knowledge_sources AS website_source
          WHERE website_source.business_id=tenant_id AND website_source.id=target_source
            AND website_source.status='AUTHORIZED' FOR SHARE;
        IF NOT FOUND THEN RETURN; END IF;
        SELECT page.* INTO page_row
          FROM public.website_knowledge_pages AS page
          WHERE page.business_id=tenant_id AND page.source_id=target_source
            AND page.id=target_page AND page.selected=true FOR UPDATE;
        IF NOT FOUND OR NOT EXISTS(
          SELECT 1 FROM public.website_knowledge_revisions AS revision
          JOIN public.knowledge_documents AS document
            ON document.business_id=revision.business_id AND document.id=page_row.document_id
              AND document.draft_revision_id=revision.document_revision_id
          WHERE revision.business_id=tenant_id AND revision.page_id=page_row.id
            AND revision.authorization_version=source_row.authorization_version
            AND revision.review_status='PENDING_REVIEW'
        ) THEN RETURN; END IF;
        IF NOT public.kleva_knowledge_document_publish(page_row.document_id) THEN RETURN; END IF;
        UPDATE public.website_knowledge_revisions AS revision SET publication_status='UNPUBLISHED'
          WHERE revision.business_id=tenant_id AND revision.page_id=page_row.id
            AND revision.publication_status='PUBLISHED'
            AND revision.document_revision_id<>(
              SELECT document.published_revision_id FROM public.knowledge_documents AS document
              WHERE document.business_id=tenant_id AND document.id=page_row.document_id
            );
        UPDATE public.website_knowledge_revisions AS revision
          SET review_status='APPROVED',publication_status='PUBLISHED'
          WHERE revision.business_id=tenant_id AND revision.page_id=page_row.id
            AND revision.document_revision_id=(
              SELECT document.published_revision_id FROM public.knowledge_documents AS document
              WHERE document.business_id=tenant_id AND document.id=page_row.document_id
            );
        UPDATE public.knowledge_documents AS document
          SET title=left(COALESCE((
            SELECT revision.title FROM public.website_knowledge_revisions AS revision
            WHERE revision.business_id=tenant_id AND revision.page_id=page_row.id
              AND revision.document_revision_id=document.published_revision_id
          ),document.title),160)
          WHERE document.business_id=tenant_id AND document.id=page_row.document_id;
        UPDATE public.website_knowledge_pages AS page
          SET status='PUBLISHED',updated_at=now()
          WHERE page.business_id=tenant_id AND page.id=page_row.id;
        INSERT INTO public.website_knowledge_audit_events(business_id,source_id,actor_account_id,action,safe_metadata)
          VALUES(tenant_id,target_source,
            public.kleva_session_account(NULLIF(current_setting('kleva.session_digest',true),'')),
            'PAGE_PUBLISHED',jsonb_build_object('pageId',page_row.id));
        RETURN QUERY
          SELECT page_row.document_id,document.published_revision_id,'PUBLISHED'::text
          FROM public.knowledge_documents AS document
          WHERE document.business_id=tenant_id AND document.id=page_row.document_id;
      END $$;
      REVOKE ALL ON FUNCTION public.kleva_website_page_publish(uuid,uuid) FROM PUBLIC;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION public.kleva_platform_operator_revoke(operator_id uuid)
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
      REVOKE ALL ON FUNCTION public.kleva_platform_operator_revoke(uuid) FROM PUBLIC;

      CREATE OR REPLACE FUNCTION public.kleva_website_crawl_start(target_key uuid,target_source uuid,target_urls jsonb,target_sitemap boolean,target_mode text,min_refresh_hours integer)
      RETURNS TABLE(id uuid,status text,mode text,created_at timestamptz)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; existing public.website_knowledge_runs%ROWTYPE; new_id uuid:=gen_random_uuid(); source public.website_knowledge_sources%ROWTYPE; BEGIN
        IF tenant_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') OR target_key IS NULL OR jsonb_typeof(target_urls)<>'array' OR jsonb_array_length(target_urls)>20 OR target_mode NOT IN ('DISCOVER','CRAWL') OR min_refresh_hours NOT BETWEEN 1 AND 720 THEN RAISE EXCEPTION 'website crawl request denied' USING ERRCODE='22023'; END IF;
        SELECT * INTO source FROM public.website_knowledge_sources WHERE business_id=tenant_id AND id=target_source AND status='AUTHORIZED' FOR SHARE;
        IF NOT FOUND OR source.authorized_at IS NULL OR source.authorization_version<1 THEN RAISE EXCEPTION 'website source is not authorized' USING ERRCODE='42501'; END IF;
        IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(target_urls) AS item(url) WHERE item.url !~ '^https://' OR split_part(item.url,'/',3)<>replace(source.origin,'https://','')) THEN RAISE EXCEPTION 'crawl URL is outside authorized origin' USING ERRCODE='22023'; END IF;
        IF target_mode='CRAWL' AND (target_sitemap OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(target_urls) AS item(url) WHERE NOT EXISTS(SELECT 1 FROM public.website_knowledge_pages p WHERE p.business_id=tenant_id AND p.source_id=target_source AND p.canonical_url=item.url AND p.selected=true))) THEN RAISE EXCEPTION 'crawl requires explicitly selected pages' USING ERRCODE='22023'; END IF;
        SELECT * INTO existing FROM public.website_knowledge_runs r WHERE r.business_id=tenant_id AND r.idempotency_key=target_key;
        IF FOUND THEN IF existing.source_id<>target_source OR existing.mode<>target_mode OR existing.initial_urls<>target_urls OR existing.discover_sitemap<>target_sitemap THEN RAISE EXCEPTION 'website crawl idempotency key conflict' USING ERRCODE='22023'; END IF; RETURN QUERY SELECT existing.id,existing.status,existing.mode,existing.created_at; RETURN; END IF;
        IF target_mode='CRAWL' AND source.last_successful_refresh_at > now()-make_interval(hours=>min_refresh_hours) THEN RAISE EXCEPTION 'website refresh frequency limit reached' USING ERRCODE='22023'; END IF;
        IF (SELECT count(*) FROM public.website_knowledge_runs r WHERE r.business_id=tenant_id AND r.status IN ('PENDING','RUNNING'))>=3 THEN RAISE EXCEPTION 'website crawl queue limit reached' USING ERRCODE='54000'; END IF;
        INSERT INTO public.website_knowledge_runs(id,business_id,source_id,idempotency_key,mode,initial_urls,discover_sitemap) VALUES(new_id,tenant_id,target_source,target_key,target_mode,target_urls,target_sitemap);
        INSERT INTO public.outbox_operations(id,"businessId",operation,metadata) VALUES(new_id,tenant_id,'knowledge.website.crawl',jsonb_build_object('runId',new_id));
        RETURN QUERY SELECT new_id,'PENDING'::text,target_mode,now();
      END $$;
      REVOKE ALL ON FUNCTION public.kleva_website_crawl_start(uuid,uuid,jsonb,boolean,text,integer) FROM PUBLIC;

      CREATE OR REPLACE FUNCTION public.kleva_website_page_list(target_source uuid)
      RETURNS TABLE(id uuid,canonical_url text,depth integer,selected boolean,status text,title text,content_preview text,document_id uuid,document_status text,revision_id uuid,content_checksum text,fetched_at timestamptz,review_status text)
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE tenant_id uuid:=NULLIF(current_setting('kleva.business_id',true),'')::uuid; BEGIN
        IF tenant_id IS NULL OR public.kleva_current_role() NOT IN ('owner','editor') THEN RAISE EXCEPTION 'website pages access denied' USING ERRCODE='42501'; END IF;
        RETURN QUERY SELECT p.id,p.canonical_url,p.depth,p.selected,p.status,COALESCE(NULLIF(wr.title,''),d.title)::text,(SELECT left(x.content,600)::text FROM public.knowledge_document_pages x WHERE x.business_id=p.business_id AND x.document_id=p.document_id AND x.revision_id=COALESCE(d.draft_revision_id,d.published_revision_id) ORDER BY x.page_number LIMIT 1),p.document_id,d.status,d.published_revision_id,wr.content_checksum,wr.fetched_at,wr.review_status
          FROM public.website_knowledge_pages p JOIN public.website_knowledge_sources s ON s.business_id=p.business_id AND s.id=p.source_id JOIN public.knowledge_documents d ON d.business_id=p.business_id AND d.id=p.document_id
          LEFT JOIN LATERAL(SELECT r.content_checksum,r.fetched_at,r.title,r.review_status FROM public.website_knowledge_revisions r WHERE r.business_id=p.business_id AND r.page_id=p.id ORDER BY r.created_at DESC LIMIT 1) wr ON true
          WHERE p.business_id=tenant_id AND p.source_id=target_source ORDER BY p.depth,p.canonical_url LIMIT 250;
      END $$;
      REVOKE ALL ON FUNCTION public.kleva_website_page_list(uuid) FROM PUBLIC;

      CREATE OR REPLACE FUNCTION public.kleva_website_page_publish(target_source uuid,target_page uuid)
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
      REVOKE ALL ON FUNCTION public.kleva_website_page_publish(uuid,uuid) FROM PUBLIC;
    `);
  }
}
