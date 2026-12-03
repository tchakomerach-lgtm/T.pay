-- 161: versioned partner KYC evidence and database-enforced validity gates.
-- Existing licence evidence without a verified expiry is intentionally treated as invalid
-- until the partner submits a renewed, reviewed document.

ALTER TABLE community_tontine_mf_partner_documents
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS supersedes_document_id uuid,
  ADD COLUMN IF NOT EXISTS document_version integer NOT NULL DEFAULT 1;

ALTER TABLE community_tontine_mf_partner_documents
  ADD CONSTRAINT community_tontine_mf_partner_documents_version_positive
  CHECK (document_version > 0);

CREATE UNIQUE INDEX IF NOT EXISTS uq_community_tontine_mf_partner_documents_lineage
  ON community_tontine_mf_partner_documents
    (organization_id,tontine_group_id,onboarding_id,document_type,id);

ALTER TABLE community_tontine_mf_partner_documents
  ADD CONSTRAINT community_tontine_mf_partner_documents_supersedes_fk
  FOREIGN KEY (organization_id,tontine_group_id,onboarding_id,document_type,supersedes_document_id)
  REFERENCES community_tontine_mf_partner_documents
    (organization_id,tontine_group_id,onboarding_id,document_type,id)
  ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_community_tontine_mf_partner_documents_single_successor
  ON community_tontine_mf_partner_documents(supersedes_document_id)
  WHERE supersedes_document_id IS NOT NULL;

ALTER TABLE community_tontine_mf_partner_upload_intents
  ADD COLUMN IF NOT EXISTS document_expires_at timestamptz;

CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_document_version_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_parent_status text;
  v_previous community_tontine_mf_partner_documents%ROWTYPE;
  v_expiry timestamptz;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RETURN NEW;
  END IF;

  SELECT status INTO v_parent_status
  FROM community_tontine_mf_partner_onboarding
  WHERE organization_id=NEW.organization_id
    AND tontine_group_id=NEW.tontine_group_id
    AND id=NEW.onboarding_id
  FOR UPDATE;

  IF v_parent_status IS NULL OR v_parent_status NOT IN ('DRAFT','APPROVED') THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_DOCUMENT_RENEWAL_STATE_DENIED';
  END IF;

  SELECT d.* INTO v_previous
  FROM community_tontine_mf_partner_documents d
  WHERE d.organization_id=NEW.organization_id
    AND d.tontine_group_id=NEW.tontine_group_id
    AND d.onboarding_id=NEW.onboarding_id
    AND d.document_type=NEW.document_type
    AND NOT EXISTS (
      SELECT 1 FROM community_tontine_mf_partner_documents successor
      WHERE successor.supersedes_document_id=d.id
    )
  ORDER BY d.document_version DESC,d.uploaded_at DESC,d.id DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    NEW.supersedes_document_id := v_previous.id;
    NEW.document_version := v_previous.document_version + 1;
  ELSE
    NEW.supersedes_document_id := NULL;
    NEW.document_version := 1;
  END IF;

  SELECT i.document_expires_at INTO v_expiry
  FROM community_tontine_mf_partner_upload_intents i
  WHERE i.organization_id=NEW.organization_id
    AND i.tontine_group_id=NEW.tontine_group_id
    AND i.onboarding_id=NEW.onboarding_id
    AND i.actor_id=NEW.uploaded_by
    AND i.private_object_ref=NEW.private_object_ref
    AND i.content_sha256=NEW.sha256
    AND i.status='UPLOADED'
  ORDER BY i.created_at DESC
  LIMIT 1;

  IF v_expiry IS NOT NULL THEN
    NEW.expires_at := v_expiry;
  END IF;

  IF NEW.document_type='LICENSE' AND NEW.expires_at IS NULL THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_LICENSE_EXPIRY_REQUIRED';
  END IF;
  IF NEW.expires_at IS NOT NULL AND NEW.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_DOCUMENT_ALREADY_EXPIRED';
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS community_tontine_mf_partner_document_version_guard
  ON community_tontine_mf_partner_documents;
CREATE TRIGGER community_tontine_mf_partner_document_version_guard
BEFORE INSERT ON community_tontine_mf_partner_documents
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_partner_document_version_guard();

CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_kyc_valid(
  p_organization_id uuid,
  p_group_id uuid,
  p_microfinance_id uuid
) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM community_tontine_mf_partner_onboarding o
    WHERE o.organization_id=p_organization_id
      AND o.tontine_group_id=p_group_id
      AND o.microfinance_id=p_microfinance_id
      AND o.status='APPROVED'
      AND EXISTS (
        SELECT 1 FROM community_tontine_mf_partner_documents d
        WHERE d.organization_id=o.organization_id
          AND d.tontine_group_id=o.tontine_group_id
          AND d.onboarding_id=o.id
          AND d.document_type='LICENSE'
          AND d.review_status='VERIFIED'
          AND d.expires_at IS NOT NULL
          AND d.expires_at > clock_timestamp()
          AND NOT EXISTS (
            SELECT 1 FROM community_tontine_mf_partner_documents s
            WHERE s.supersedes_document_id=d.id
          )
      )
      AND EXISTS (
        SELECT 1 FROM community_tontine_mf_partner_documents d
        WHERE d.organization_id=o.organization_id AND d.tontine_group_id=o.tontine_group_id
          AND d.onboarding_id=o.id AND d.document_type='REGISTRATION_CERTIFICATE'
          AND d.review_status='VERIFIED'
          AND NOT EXISTS (SELECT 1 FROM community_tontine_mf_partner_documents s WHERE s.supersedes_document_id=d.id)
      )
      AND EXISTS (
        SELECT 1 FROM community_tontine_mf_partner_documents d
        WHERE d.organization_id=o.organization_id AND d.tontine_group_id=o.tontine_group_id
          AND d.onboarding_id=o.id AND d.document_type='SIGNATORY_MANDATE'
          AND d.review_status='VERIFIED'
          AND NOT EXISTS (SELECT 1 FROM community_tontine_mf_partner_documents s WHERE s.supersedes_document_id=d.id)
      )
      AND EXISTS (
        SELECT 1 FROM community_tontine_mf_partner_documents d
        WHERE d.organization_id=o.organization_id AND d.tontine_group_id=o.tontine_group_id
          AND d.onboarding_id=o.id AND d.document_type='CONTRACT_SIGNED'
          AND d.sha256=o.contract_sha256 AND d.private_object_ref=o.contract_document_ref
          AND d.review_status='VERIFIED'
          AND NOT EXISTS (SELECT 1 FROM community_tontine_mf_partner_documents s WHERE s.supersedes_document_id=d.id)
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_approval_kyc_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status='APPROVED' AND OLD.status IS DISTINCT FROM 'APPROVED'
    AND NOT public.community_tontine_mf_partner_kyc_valid(
      NEW.organization_id,NEW.tontine_group_id,NEW.microfinance_id
    ) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_KYC_NOT_CURRENT';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS community_tontine_mf_partner_approval_kyc_guard
  ON community_tontine_mf_partner_onboarding;
CREATE TRIGGER community_tontine_mf_partner_approval_kyc_guard
BEFORE UPDATE OF status ON community_tontine_mf_partner_onboarding
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_partner_approval_kyc_guard();

COMMENT ON FUNCTION public.community_tontine_mf_partner_kyc_valid(uuid,uuid,uuid) IS
  'Returns true only when an approved partner has current verified mandatory evidence and an unexpired verified licence. Expiry is evaluated at request time; no scheduled job is required.';
