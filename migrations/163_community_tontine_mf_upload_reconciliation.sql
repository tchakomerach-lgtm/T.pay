-- 163: durable private-object reconciliation markers for interrupted R2 uploads.
-- The table is internal metadata only: no object bytes, public URLs, or browser-facing references.
CREATE TABLE community_tontine_mf_upload_reconciliation (
  id uuid PRIMARY KEY,
  intent_id uuid NOT NULL REFERENCES community_tontine_mf_partner_upload_intents(id) ON DELETE RESTRICT,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  tontine_group_id uuid NOT NULL,
  microfinance_id uuid NOT NULL,
  onboarding_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  upload_attempt_id uuid NOT NULL,
  private_object_ref text NOT NULL CHECK (
    length(btrim(private_object_ref)) BETWEEN 1 AND 1024
    AND private_object_ref LIKE 'r2://%'
    AND private_object_ref !~* '^https?://'
  ),
  expected_sha256 char(64) NOT NULL CHECK (expected_sha256 ~ '^[a-f0-9]{64}$'),
  media_type text NOT NULL CHECK (media_type IN ('application/pdf','image/jpeg','image/png')),
  expected_size_bytes bigint NOT NULL CHECK (expected_size_bytes BETWEEN 1 AND 15728640),
  state text NOT NULL CHECK (state IN ('ALLOCATED','VERIFIED','REVIEW_REQUIRED','FINALIZED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (intent_id,upload_attempt_id),
  UNIQUE (private_object_ref),
  FOREIGN KEY (tenant_id,organization_id)
    REFERENCES tpay_organization_tenants(tenant_id,organization_id) ON DELETE RESTRICT
);
CREATE INDEX ix_community_tontine_mf_upload_reconciliation_open
  ON community_tontine_mf_upload_reconciliation(tenant_id,organization_id,state,created_at)
  WHERE state IN ('ALLOCATED','VERIFIED','REVIEW_REQUIRED');

ALTER TABLE community_tontine_mf_upload_reconciliation ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_tontine_mf_upload_reconciliation FORCE ROW LEVEL SECURITY;

CREATE POLICY community_tontine_mf_upload_reconciliation_select
  ON community_tontine_mf_upload_reconciliation FOR SELECT
  USING (
    tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id()
    AND actor_id=public.tpay_current_microfinance_actor_id()
    AND public.tpay_is_current_mf_branch_manager(organization_id,tontine_group_id,microfinance_id)
  );
CREATE POLICY community_tontine_mf_upload_reconciliation_insert
  ON community_tontine_mf_upload_reconciliation FOR INSERT
  WITH CHECK (
    tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id()
    AND actor_id=public.tpay_current_microfinance_actor_id()
    AND state='ALLOCATED'
    AND public.tpay_is_current_mf_branch_manager(organization_id,tontine_group_id,microfinance_id)
    AND EXISTS (
      SELECT 1 FROM community_tontine_mf_partner_upload_intents i
      WHERE i.id=community_tontine_mf_upload_reconciliation.intent_id
        AND i.organization_id=community_tontine_mf_upload_reconciliation.organization_id
        AND i.tontine_group_id=community_tontine_mf_upload_reconciliation.tontine_group_id
        AND i.microfinance_id=community_tontine_mf_upload_reconciliation.microfinance_id
        AND i.onboarding_id=community_tontine_mf_upload_reconciliation.onboarding_id
        AND i.actor_id=community_tontine_mf_upload_reconciliation.actor_id
        AND i.status='UPLOADING'
        AND i.upload_attempt_id=community_tontine_mf_upload_reconciliation.upload_attempt_id
        AND i.media_type=community_tontine_mf_upload_reconciliation.media_type
        AND i.declared_size_bytes=community_tontine_mf_upload_reconciliation.expected_size_bytes
    )
  );
CREATE POLICY community_tontine_mf_upload_reconciliation_update
  ON community_tontine_mf_upload_reconciliation FOR UPDATE
  USING (
    tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id()
    AND actor_id=public.tpay_current_microfinance_actor_id()
    AND public.tpay_is_current_mf_branch_manager(organization_id,tontine_group_id,microfinance_id)
    AND state IN ('ALLOCATED','VERIFIED')
  )
  WITH CHECK (
    tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id()
    AND actor_id=public.tpay_current_microfinance_actor_id()
    AND public.tpay_is_current_mf_branch_manager(organization_id,tontine_group_id,microfinance_id)
    AND state IN ('VERIFIED','REVIEW_REQUIRED','FINALIZED')
  );

CREATE OR REPLACE FUNCTION public.community_tontine_mf_upload_reconciliation_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_RECONCILIATION_DELETE_FORBIDDEN';
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.state<>'ALLOCATED' OR NEW.updated_at<NEW.created_at
      OR NOT EXISTS (
        SELECT 1 FROM public.community_tontine_mf_partner_upload_intents i
        WHERE i.id=NEW.intent_id AND i.organization_id=NEW.organization_id
          AND i.tontine_group_id=NEW.tontine_group_id AND i.microfinance_id=NEW.microfinance_id
          AND i.onboarding_id=NEW.onboarding_id AND i.actor_id=NEW.actor_id
          AND i.status='UPLOADING' AND i.upload_attempt_id=NEW.upload_attempt_id
          AND i.media_type=NEW.media_type AND i.declared_size_bytes=NEW.expected_size_bytes
      ) THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_RECONCILIATION_INITIAL_STATE_INVALID';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.intent_id IS DISTINCT FROM OLD.intent_id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.tontine_group_id IS DISTINCT FROM OLD.tontine_group_id
    OR NEW.microfinance_id IS DISTINCT FROM OLD.microfinance_id
    OR NEW.onboarding_id IS DISTINCT FROM OLD.onboarding_id
    OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
    OR NEW.upload_attempt_id IS DISTINCT FROM OLD.upload_attempt_id
    OR NEW.private_object_ref IS DISTINCT FROM OLD.private_object_ref
    OR NEW.expected_sha256 IS DISTINCT FROM OLD.expected_sha256
    OR NEW.media_type IS DISTINCT FROM OLD.media_type
    OR NEW.expected_size_bytes IS DISTINCT FROM OLD.expected_size_bytes
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_RECONCILIATION_IDENTITY_IMMUTABLE';
  END IF;
  IF NOT (
    (OLD.state='ALLOCATED' AND NEW.state IN ('VERIFIED','REVIEW_REQUIRED'))
    OR (OLD.state='VERIFIED' AND NEW.state IN ('REVIEW_REQUIRED','FINALIZED'))
  ) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_RECONCILIATION_TRANSITION_DENIED';
  END IF;
  IF NEW.state='VERIFIED' AND NOT EXISTS (
    SELECT 1 FROM public.community_tontine_mf_partner_upload_intents i
    WHERE i.id=NEW.intent_id AND i.organization_id=NEW.organization_id
      AND i.tontine_group_id=NEW.tontine_group_id AND i.microfinance_id=NEW.microfinance_id
      AND i.onboarding_id=NEW.onboarding_id AND i.actor_id=NEW.actor_id
      AND i.status='UPLOADED' AND i.upload_attempt_id=NEW.upload_attempt_id
      AND i.private_object_ref=NEW.private_object_ref
      AND i.content_sha256=NEW.expected_sha256
      AND i.actual_size_bytes=NEW.expected_size_bytes
  ) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_RECONCILIATION_VERIFICATION_MISMATCH';
  END IF;
  IF NEW.state='FINALIZED' AND NOT EXISTS (
    SELECT 1 FROM public.community_tontine_mf_partner_upload_intents i
    WHERE i.id=NEW.intent_id AND i.organization_id=NEW.organization_id
      AND i.tontine_group_id=NEW.tontine_group_id AND i.microfinance_id=NEW.microfinance_id
      AND i.onboarding_id=NEW.onboarding_id AND i.actor_id=NEW.actor_id
      AND i.status='FINALIZED' AND i.upload_attempt_id=NEW.upload_attempt_id
      AND i.private_object_ref=NEW.private_object_ref
      AND i.content_sha256=NEW.expected_sha256
      AND i.actual_size_bytes=NEW.expected_size_bytes
  ) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_RECONCILIATION_FINALIZATION_MISMATCH';
  END IF;
  NEW.updated_at:=GREATEST(clock_timestamp(),OLD.updated_at+interval '1 microsecond');
  RETURN NEW;
END $$;

CREATE TRIGGER community_tontine_mf_upload_reconciliation_guard
BEFORE INSERT OR UPDATE OR DELETE ON community_tontine_mf_upload_reconciliation
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_upload_reconciliation_guard();

COMMENT ON TABLE community_tontine_mf_upload_reconciliation IS
  'Private R2 object candidates for interrupted partner-document uploads. Reconciliation is manual/read-only; no automatic object deletion is permitted.';
