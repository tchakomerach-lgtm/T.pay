-- 155: contractual onboarding of a microfinance partner to an independent community tontine.
-- This records eligibility and agreement evidence only; it grants no staff access and performs no financial posting.

CREATE TABLE IF NOT EXISTS community_tontine_mf_partner_onboarding (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  tontine_group_id uuid NOT NULL,
  microfinance_id uuid NOT NULL,
  legal_name text NOT NULL CHECK (length(btrim(legal_name)) BETWEEN 2 AND 240),
  registration_number text NOT NULL CHECK (length(btrim(registration_number)) BETWEEN 2 AND 120),
  country_code char(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  contact_email text,
  contact_phone text,
  status text NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT','SUBMITTED','UNDER_REVIEW','APPROVED','REJECTED','SUSPENDED','REVOKED')),
  contract_version text,
  contract_sha256 char(64),
  contract_document_ref text CHECK (contract_document_ref IS NULL OR (length(btrim(contract_document_ref)) BETWEEN 1 AND 1024 AND contract_document_ref !~* '^https?://')),
  partner_signatory_actor_id uuid,
  partner_signed_at timestamptz,
  community_approved_by uuid,
  community_approved_at timestamptz,
  decision_reason text,
  submitted_by uuid NOT NULL,
  last_actor_id uuid NOT NULL,
  submitted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_modified_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (organization_id,tontine_group_id,id),
  FOREIGN KEY (organization_id,tontine_group_id)
    REFERENCES tontine_groups(organization_id,id) ON DELETE RESTRICT,
  CHECK (contract_sha256 IS NULL OR contract_sha256 ~ '^[a-fA-F0-9]{64}$'),
  CHECK (
    status NOT IN ('SUBMITTED','UNDER_REVIEW','APPROVED','SUSPENDED','REVOKED')
    OR (contract_version IS NOT NULL AND length(btrim(contract_version))>0
      AND contract_sha256 IS NOT NULL AND contract_document_ref IS NOT NULL
      AND partner_signatory_actor_id IS NOT NULL AND partner_signed_at IS NOT NULL
      AND submitted_at IS NOT NULL)
  ),
  CHECK (status <> 'APPROVED' OR
    (community_approved_by IS NOT NULL AND community_approved_at IS NOT NULL
      AND community_approved_by <> submitted_by
      AND community_approved_by <> partner_signatory_actor_id)),
  CHECK (status NOT IN ('REJECTED','SUSPENDED','REVOKED') OR length(btrim(coalesce(decision_reason,'')))>0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_community_tontine_mf_partner_onboarding_live
  ON community_tontine_mf_partner_onboarding(organization_id,tontine_group_id,microfinance_id)
  WHERE status NOT IN ('REJECTED','REVOKED');
CREATE INDEX IF NOT EXISTS ix_community_tontine_mf_partner_onboarding_status
  ON community_tontine_mf_partner_onboarding(organization_id,tontine_group_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS community_tontine_mf_partner_documents (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  tontine_group_id uuid NOT NULL,
  onboarding_id uuid NOT NULL,
  document_type text NOT NULL CHECK (document_type IN
    ('LICENSE','REGISTRATION_CERTIFICATE','SIGNATORY_MANDATE','CONTRACT_SIGNED','TAX_DOCUMENT','OTHER')),
  private_object_ref text NOT NULL CHECK (length(btrim(private_object_ref)) BETWEEN 1 AND 1024 AND private_object_ref !~* '^https?://'),
  sha256 char(64) NOT NULL CHECK (sha256 ~ '^[a-fA-F0-9]{64}$'),
  media_type text NOT NULL CHECK (length(btrim(media_type)) BETWEEN 3 AND 120),
  uploaded_by uuid NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  review_status text NOT NULL DEFAULT 'PENDING' CHECK (review_status IN ('PENDING','VERIFIED','REJECTED')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_reason text,
  FOREIGN KEY (organization_id,tontine_group_id,onboarding_id)
    REFERENCES community_tontine_mf_partner_onboarding(organization_id,tontine_group_id,id) ON DELETE RESTRICT,
  CHECK ((review_status='PENDING' AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (review_status IN ('VERIFIED','REJECTED') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ix_community_tontine_mf_partner_documents_scope
  ON community_tontine_mf_partner_documents(organization_id,tontine_group_id,onboarding_id,document_type);

CREATE TABLE IF NOT EXISTS community_tontine_mf_partner_onboarding_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL,
  tontine_group_id uuid NOT NULL,
  onboarding_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN
    ('CREATED','DOCUMENT_ADDED','DOCUMENT_REVIEWED','SUBMITTED','REVIEW_STARTED','APPROVED','REJECTED','SUSPENDED','REVOKED')),
  reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata)='object'),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id,tontine_group_id,onboarding_id)
    REFERENCES community_tontine_mf_partner_onboarding(organization_id,tontine_group_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS ix_community_tontine_mf_partner_onboarding_audit
  ON community_tontine_mf_partner_onboarding_audit(organization_id,tontine_group_id,onboarding_id,occurred_at,id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'community_tontine_mf_partner_onboarding',
    'community_tontine_mf_partner_documents',
    'community_tontine_mf_partner_onboarding_audit'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I',t||'_organization_scope',t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (organization_id=public.tpay_current_organization_id()) WITH CHECK (organization_id=public.tpay_current_organization_id())',
      t||'_organization_scope',t
    );
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_onboarding_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_DELETE_FORBIDDEN'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_MUST_START_DRAFT'; END IF;
    IF NEW.last_actor_id IS DISTINCT FROM NEW.submitted_by THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_CREATOR_MISMATCH'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.last_actor_id IS NULL THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_ACTOR_REQUIRED'; END IF;
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.tontine_group_id IS DISTINCT FROM OLD.tontine_group_id
    OR NEW.microfinance_id IS DISTINCT FROM OLD.microfinance_id
    OR NEW.legal_name IS DISTINCT FROM OLD.legal_name
    OR NEW.registration_number IS DISTINCT FROM OLD.registration_number
    OR NEW.country_code IS DISTINCT FROM OLD.country_code
    OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_IDENTITY_IMMUTABLE';
  END IF;
  IF NEW.status='APPROVED' AND OLD.status IS DISTINCT FROM 'APPROVED' THEN
    IF NEW.community_approved_by IS NULL OR NEW.community_approved_by=NEW.submitted_by
      OR NEW.community_approved_by=NEW.partner_signatory_actor_id THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_COMMUNITY_APPROVER_INDEPENDENT_REQUIRED';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM community_tontine_role_grants g
      WHERE g.organization_id=NEW.organization_id AND g.group_id=NEW.tontine_group_id
        AND g.actor_id=NEW.community_approved_by AND g.role IN ('FOUNDER','COMMUNITY_ADMIN')
        AND g.revoked_at IS NULL AND g.valid_from<=now() AND g.expires_at>now()) THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_COMMUNITY_ADMIN_REQUIRED';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM community_tontine_mf_partner_documents d
      WHERE d.organization_id=NEW.organization_id AND d.tontine_group_id=NEW.tontine_group_id
        AND d.onboarding_id=NEW.id AND d.document_type='LICENSE' AND d.review_status='VERIFIED')
      OR NOT EXISTS (SELECT 1 FROM community_tontine_mf_partner_documents d
      WHERE d.organization_id=NEW.organization_id AND d.tontine_group_id=NEW.tontine_group_id
        AND d.onboarding_id=NEW.id AND d.document_type='REGISTRATION_CERTIFICATE' AND d.review_status='VERIFIED')
      OR NOT EXISTS (SELECT 1 FROM community_tontine_mf_partner_documents d
      WHERE d.organization_id=NEW.organization_id AND d.tontine_group_id=NEW.tontine_group_id
        AND d.onboarding_id=NEW.id AND d.document_type='SIGNATORY_MANDATE' AND d.review_status='VERIFIED')
      OR NOT EXISTS (SELECT 1 FROM community_tontine_mf_partner_documents d
      WHERE d.organization_id=NEW.organization_id AND d.tontine_group_id=NEW.tontine_group_id
        AND d.onboarding_id=NEW.id AND d.document_type='CONTRACT_SIGNED'
        AND d.sha256=NEW.contract_sha256 AND d.private_object_ref=NEW.contract_document_ref
        AND d.review_status='VERIFIED') THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_REQUIRED_EVIDENCE_NOT_VERIFIED';
    END IF;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status='DRAFT' AND NEW.status='SUBMITTED')
    OR (OLD.status='SUBMITTED' AND NEW.status IN ('UNDER_REVIEW','REJECTED'))
    OR (OLD.status='UNDER_REVIEW' AND NEW.status IN ('APPROVED','REJECTED'))
    OR (OLD.status='APPROVED' AND NEW.status IN ('SUSPENDED','REVOKED'))
    OR (OLD.status='SUSPENDED' AND NEW.status IN ('UNDER_REVIEW','REVOKED'))
  ) THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_TRANSITION_DENIED'; END IF;
  IF OLD.status='APPROVED' AND NEW.status='APPROVED'
    AND (NEW.contract_version IS DISTINCT FROM OLD.contract_version
      OR NEW.contract_sha256 IS DISTINCT FROM OLD.contract_sha256
      OR NEW.contract_document_ref IS DISTINCT FROM OLD.contract_document_ref
      OR NEW.partner_signatory_actor_id IS DISTINCT FROM OLD.partner_signatory_actor_id
      OR NEW.partner_signed_at IS DISTINCT FROM OLD.partner_signed_at) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_APPROVED_CONTRACT_IMMUTABLE';
  END IF;
  NEW.version := OLD.version + 1;
  NEW.last_modified_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS community_tontine_mf_partner_onboarding_guard ON community_tontine_mf_partner_onboarding;
CREATE TRIGGER community_tontine_mf_partner_onboarding_guard
BEFORE INSERT OR UPDATE OR DELETE ON community_tontine_mf_partner_onboarding
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_partner_onboarding_guard();

CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_onboarding_audit_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_AUDIT_IMMUTABLE'; END $$;
DROP TRIGGER IF EXISTS community_tontine_mf_partner_onboarding_audit_immutable ON community_tontine_mf_partner_onboarding_audit;
CREATE TRIGGER community_tontine_mf_partner_onboarding_audit_immutable
BEFORE UPDATE OR DELETE OR TRUNCATE ON community_tontine_mf_partner_onboarding_audit
FOR EACH STATEMENT EXECUTE FUNCTION public.community_tontine_mf_partner_onboarding_audit_immutable();

COMMENT ON TABLE community_tontine_mf_partner_onboarding IS
  'Partner application and signed contract for an independent community tontine. Approval does not provision staff grants or activate payment rails.';
COMMENT ON TABLE community_tontine_mf_partner_documents IS
  'Private object references and SHA-256 evidence metadata only; raw identity documents must never be stored in PostgreSQL.';

-- Persist lifecycle events from the same transaction as each state mutation.
CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_onboarding_audit_write()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_action text; v_reason text; v_metadata jsonb;
BEGIN
  IF TG_OP='INSERT' THEN
    v_action := 'CREATED';
    v_reason := NULL;
    v_metadata := jsonb_build_object('status',NEW.status,'version',NEW.version);
    INSERT INTO community_tontine_mf_partner_onboarding_audit
      (organization_id,tontine_group_id,onboarding_id,actor_id,action,reason,metadata)
    VALUES (NEW.organization_id,NEW.tontine_group_id,NEW.id,NEW.last_actor_id,v_action,v_reason,v_metadata);
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    v_action := CASE NEW.status
      WHEN 'SUBMITTED' THEN 'SUBMITTED'
      WHEN 'UNDER_REVIEW' THEN 'REVIEW_STARTED'
      WHEN 'APPROVED' THEN 'APPROVED'
      WHEN 'REJECTED' THEN 'REJECTED'
      WHEN 'SUSPENDED' THEN 'SUSPENDED'
      WHEN 'REVOKED' THEN 'REVOKED'
      ELSE NULL END;
    IF v_action IS NOT NULL THEN
      INSERT INTO community_tontine_mf_partner_onboarding_audit
        (organization_id,tontine_group_id,onboarding_id,actor_id,action,reason,metadata)
      VALUES (NEW.organization_id,NEW.tontine_group_id,NEW.id,NEW.last_actor_id,v_action,
        NULLIF(btrim(NEW.decision_reason),''),jsonb_build_object(
          'from',OLD.status,'to',NEW.status,'version',NEW.version,
          'contract_version',NEW.contract_version,'contract_sha256',NEW.contract_sha256));
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS community_tontine_mf_partner_onboarding_audit_write ON community_tontine_mf_partner_onboarding;
CREATE TRIGGER community_tontine_mf_partner_onboarding_audit_write
AFTER INSERT OR UPDATE ON community_tontine_mf_partner_onboarding
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_partner_onboarding_audit_write();

CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_document_audit_write()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_action text; v_actor uuid; v_reason text; v_metadata jsonb;
BEGIN
  IF TG_OP='INSERT' THEN
    v_action := 'DOCUMENT_ADDED'; v_actor := NEW.uploaded_by;
    v_reason := NULL;
    v_metadata := jsonb_build_object('document_id',NEW.id,'document_type',NEW.document_type,'sha256',NEW.sha256);
  ELSE
    IF NEW.review_status IS NOT DISTINCT FROM OLD.review_status THEN RETURN NEW; END IF;
    v_action := 'DOCUMENT_REVIEWED'; v_actor := NEW.reviewed_by; v_reason := NEW.review_reason;
    v_metadata := jsonb_build_object('document_id',NEW.id,'document_type',NEW.document_type,
      'sha256',NEW.sha256,'review_status',NEW.review_status);
  END IF;
  INSERT INTO community_tontine_mf_partner_onboarding_audit
    (organization_id,tontine_group_id,onboarding_id,actor_id,action,reason,metadata)
  VALUES (NEW.organization_id,NEW.tontine_group_id,NEW.onboarding_id,v_actor,v_action,
    NULLIF(btrim(v_reason),''),v_metadata);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS community_tontine_mf_partner_document_audit_write ON community_tontine_mf_partner_documents;
CREATE TRIGGER community_tontine_mf_partner_document_audit_write
AFTER INSERT OR UPDATE ON community_tontine_mf_partner_documents
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_partner_document_audit_write();

CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_document_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_PARTNER_DOCUMENT_DELETE_FORBIDDEN'; END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.tontine_group_id IS DISTINCT FROM OLD.tontine_group_id
    OR NEW.onboarding_id IS DISTINCT FROM OLD.onboarding_id
    OR NEW.document_type IS DISTINCT FROM OLD.document_type
    OR NEW.private_object_ref IS DISTINCT FROM OLD.private_object_ref
    OR NEW.sha256 IS DISTINCT FROM OLD.sha256
    OR NEW.media_type IS DISTINCT FROM OLD.media_type
    OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
    OR NEW.uploaded_at IS DISTINCT FROM OLD.uploaded_at THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_PARTNER_DOCUMENT_EVIDENCE_IMMUTABLE';
  END IF;
  IF NEW.review_status IS DISTINCT FROM OLD.review_status AND NOT
    (OLD.review_status='PENDING' AND NEW.review_status IN ('VERIFIED','REJECTED')) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_PARTNER_DOCUMENT_REVIEW_TRANSITION_DENIED';
  END IF;
  IF OLD.review_status <> 'PENDING'
    AND (NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
      OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
      OR NEW.review_reason IS DISTINCT FROM OLD.review_reason) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_PARTNER_DOCUMENT_REVIEW_EVIDENCE_IMMUTABLE';
  END IF;
  IF NEW.review_status='PENDING'
    AND (NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_PARTNER_DOCUMENT_REVIEWER_NOT_ALLOWED';
  END IF;
  IF NEW.review_status IN ('VERIFIED','REJECTED') AND
    (NEW.reviewed_by IS NULL OR NEW.reviewed_at IS NULL) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_PARTNER_DOCUMENT_REVIEWER_REQUIRED';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS community_tontine_mf_partner_document_guard ON community_tontine_mf_partner_documents;
CREATE TRIGGER community_tontine_mf_partner_document_guard
BEFORE UPDATE OR DELETE ON community_tontine_mf_partner_documents
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_partner_document_guard();
