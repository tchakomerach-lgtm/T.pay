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
          AND (d.expires_at IS NULL OR d.expires_at > clock_timestamp())
          AND NOT EXISTS (SELECT 1 FROM community_tontine_mf_partner_documents s WHERE s.supersedes_document_id=d.id)
      )
      AND EXISTS (
        SELECT 1 FROM community_tontine_mf_partner_documents d
        WHERE d.organization_id=o.organization_id AND d.tontine_group_id=o.tontine_group_id
          AND d.onboarding_id=o.id AND d.document_type='SIGNATORY_MANDATE'
          AND d.review_status='VERIFIED'
          AND (d.expires_at IS NULL OR d.expires_at > clock_timestamp())
          AND NOT EXISTS (SELECT 1 FROM community_tontine_mf_partner_documents s WHERE s.supersedes_document_id=d.id)
      )
      AND EXISTS (
        SELECT 1 FROM community_tontine_mf_partner_documents d
        WHERE d.organization_id=o.organization_id AND d.tontine_group_id=o.tontine_group_id
          AND d.onboarding_id=o.id AND d.document_type='CONTRACT_SIGNED'
          AND d.sha256=o.contract_sha256 AND d.private_object_ref=o.contract_document_ref
          AND d.review_status='VERIFIED'
          AND (d.expires_at IS NULL OR d.expires_at > clock_timestamp())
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
  'Returns true only when an approved partner has current verified mandatory evidence, an unexpired licence, and no expired mandatory document. Expiry is evaluated at request time; no scheduled job is required.';


-- Permit a branch manager to submit replacement evidence after approval while
-- preserving the original onboarding decision and all previous document rows.
CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_upload_intent_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status text;
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_DELETE_FORBIDDEN';
  END IF;
  IF NEW.organization_id IS DISTINCT FROM public.tpay_current_organization_id()
    OR NEW.actor_id IS DISTINCT FROM NULLIF(current_setting('tpay.microfinance_actor_id',true),'')::uuid THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_ACTOR_SCOPE_DENIED';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM community_tontine_mf_access a
    WHERE a.organization_id=NEW.organization_id
      AND a.tontine_group_id=NEW.tontine_group_id
      AND a.microfinance_id=NEW.microfinance_id
      AND a.actor_id=NEW.actor_id
      AND a.role='branch_manager' AND a.status='active'
      AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())
  ) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED';
  END IF;
  SELECT status INTO v_status
    FROM community_tontine_mf_partner_onboarding
    WHERE organization_id=NEW.organization_id
      AND tontine_group_id=NEW.tontine_group_id
      AND microfinance_id=NEW.microfinance_id
      AND id=NEW.onboarding_id
    FOR SHARE;
  IF NOT FOUND OR v_status NOT IN ('DRAFT','APPROVED') THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_NOT_EDITABLE';
  END IF;

  IF TG_OP='INSERT' THEN
    IF NEW.status<>'RESERVED' OR NEW.private_object_ref IS NOT NULL
      OR NEW.content_sha256 IS NOT NULL OR NEW.actual_size_bytes IS NOT NULL
      OR NEW.upload_attempt_id IS NOT NULL OR NEW.lease_expires_at IS NOT NULL THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_MUST_START_RESERVED';
    END IF;
    IF v_status='APPROVED' AND NEW.document_type='CONTRACT_SIGNED' THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_CONTRACT_AMENDMENT_FLOW_REQUIRED';
    END IF;
    IF NEW.document_type='LICENSE'
      AND (NEW.document_expires_at IS NULL OR NEW.document_expires_at<=clock_timestamp()) THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_LICENSE_EXPIRY_REQUIRED';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.tontine_group_id IS DISTINCT FROM OLD.tontine_group_id
    OR NEW.microfinance_id IS DISTINCT FROM OLD.microfinance_id
    OR NEW.onboarding_id IS DISTINCT FROM OLD.onboarding_id
    OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
    OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.request_fingerprint IS DISTINCT FROM OLD.request_fingerprint
    OR NEW.document_type IS DISTINCT FROM OLD.document_type
    OR NEW.media_type IS DISTINCT FROM OLD.media_type
    OR NEW.declared_size_bytes IS DISTINCT FROM OLD.declared_size_bytes
    OR NEW.document_expires_at IS DISTINCT FROM OLD.document_expires_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_IDENTITY_IMMUTABLE';
  END IF;

  IF OLD.status='RESERVED' AND NEW.status='UPLOADING' THEN
    IF OLD.expires_at<=clock_timestamp() OR NEW.upload_attempt_id IS NULL
      OR NEW.lease_expires_at<=clock_timestamp()
      OR NEW.lease_expires_at>clock_timestamp()+interval '10 minutes' THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_LEASE_INVALID';
    END IF;
  ELSIF OLD.status='UPLOADING' AND NEW.status='UPLOADING' THEN
    IF OLD.lease_expires_at<=clock_timestamp() THEN
      IF NEW.upload_attempt_id IS NULL OR NEW.upload_attempt_id=OLD.upload_attempt_id
        OR NEW.lease_expires_at<=clock_timestamp()
        OR NEW.lease_expires_at>clock_timestamp()+interval '10 minutes' THEN
        RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_LEASE_RECLAIM_INVALID';
      END IF;
    ELSE
      IF NEW.upload_attempt_id IS DISTINCT FROM OLD.upload_attempt_id
        OR NEW.lease_expires_at<=OLD.lease_expires_at
        OR NEW.lease_expires_at>clock_timestamp()+interval '10 minutes' THEN
        RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_LEASE_RENEWAL_INVALID';
      END IF;
    END IF;
  ELSIF OLD.status='UPLOADING' AND NEW.status='UPLOADED' THEN
    IF OLD.expires_at<=clock_timestamp() OR OLD.lease_expires_at<=clock_timestamp()
      OR NEW.upload_attempt_id IS DISTINCT FROM OLD.upload_attempt_id
      OR NEW.lease_expires_at IS NOT NULL
      OR NEW.private_object_ref IS NULL OR NEW.content_sha256 IS NULL
      OR NEW.actual_size_bytes IS NULL OR NEW.actual_size_bytes<>NEW.declared_size_bytes
      OR NEW.uploaded_at IS NULL OR NEW.finalized_at IS NOT NULL THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_UPLOAD_INVALID';
    END IF;
  ELSIF OLD.status='RESERVED' AND NEW.status='EXPIRED' THEN
    IF OLD.expires_at>clock_timestamp() THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_NOT_EXPIRED'; END IF;
  ELSIF OLD.status='UPLOADING' AND NEW.status='EXPIRED' THEN
    IF OLD.expires_at>clock_timestamp() THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_NOT_EXPIRED'; END IF;
  ELSIF OLD.status='UPLOADED' AND NEW.status='FINALIZED' THEN
    IF NEW.private_object_ref IS DISTINCT FROM OLD.private_object_ref
      OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256
      OR NEW.actual_size_bytes IS DISTINCT FROM OLD.actual_size_bytes
      OR NEW.uploaded_at IS DISTINCT FROM OLD.uploaded_at
      OR NEW.upload_attempt_id IS DISTINCT FROM OLD.upload_attempt_id
      OR NEW.lease_expires_at IS NOT NULL OR NEW.finalized_at IS NULL THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_FINALIZATION_INVALID';
    END IF;
  ELSE
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_TRANSITION_DENIED';
  END IF;
  RETURN NEW;
END $$;


-- Hold a shared lock on the approved onboarding row for the duration of the
-- protected operational statement. Renewal/approval takes FOR UPDATE on the
-- same row, eliminating the check-then-act race for new payout instructions.
CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_kyc_lock_valid(
  p_organization_id uuid,
  p_group_id uuid,
  p_microfinance_id uuid
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE v_onboarding_id uuid;
BEGIN
  SELECT o.id INTO v_onboarding_id
  FROM community_tontine_mf_partner_onboarding o
  WHERE o.organization_id=p_organization_id
    AND o.tontine_group_id=p_group_id
    AND o.microfinance_id=p_microfinance_id
    AND o.status='APPROVED'
  FOR SHARE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;
  RETURN public.community_tontine_mf_partner_kyc_valid(
    p_organization_id,p_group_id,p_microfinance_id
  );
END $$;

COMMENT ON FUNCTION public.community_tontine_mf_partner_kyc_lock_valid(uuid,uuid,uuid) IS
  'Atomic operational KYC gate. Holds a shared onboarding-row lock so a concurrent renewal or status decision cannot race a new payout preparation.';
 
-- Replace the original DRAFT-only document guard: APPROVED partners may upload
-- replacement evidence, but only their own active branch_manager may do so.
CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_document_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_microfinance_id uuid;
  v_status text;
  v_submitted_by uuid;
  v_signatory uuid;
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_PARTNER_DOCUMENT_DELETE_FORBIDDEN';
  END IF;

  SELECT microfinance_id,status,submitted_by,partner_signatory_actor_id
    INTO v_microfinance_id,v_status,v_submitted_by,v_signatory
  FROM community_tontine_mf_partner_onboarding
  WHERE organization_id=NEW.organization_id
    AND tontine_group_id=NEW.tontine_group_id AND id=NEW.onboarding_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_NOT_FOUND';
  END IF;

  IF TG_OP='INSERT' THEN
    IF NEW.uploaded_by IS DISTINCT FROM NULLIF(current_setting('tpay.microfinance_actor_id',true),'')::uuid THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ACTOR_CONTEXT_MISMATCH';
    END IF;
    IF v_status NOT IN ('DRAFT','APPROVED') THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_DOCUMENT_RENEWAL_STATE_DENIED';
    END IF;
    IF v_status='APPROVED' AND NEW.document_type='CONTRACT_SIGNED' THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_CONTRACT_AMENDMENT_FLOW_REQUIRED';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM community_tontine_mf_access a
      WHERE a.organization_id=NEW.organization_id
        AND a.tontine_group_id=NEW.tontine_group_id
        AND a.microfinance_id=v_microfinance_id
        AND a.actor_id=NEW.uploaded_by
        AND a.role='branch_manager' AND a.status='active'
        AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())
    ) THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.tontine_group_id IS DISTINCT FROM OLD.tontine_group_id
    OR NEW.onboarding_id IS DISTINCT FROM OLD.onboarding_id
    OR NEW.document_type IS DISTINCT FROM OLD.document_type
    OR NEW.private_object_ref IS DISTINCT FROM OLD.private_object_ref
    OR NEW.sha256 IS DISTINCT FROM OLD.sha256
    OR NEW.media_type IS DISTINCT FROM OLD.media_type
    OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
    OR NEW.uploaded_at IS DISTINCT FROM OLD.uploaded_at
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.supersedes_document_id IS DISTINCT FROM OLD.supersedes_document_id
    OR NEW.document_version IS DISTINCT FROM OLD.document_version THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_PARTNER_DOCUMENT_EVIDENCE_IMMUTABLE';
  END IF;

  IF NEW.review_status IS DISTINCT FROM OLD.review_status THEN
    IF v_status NOT IN ('UNDER_REVIEW','APPROVED') THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_DOCUMENT_REVIEW_REQUIRES_REVIEWABLE_ONBOARDING';
    END IF;
    IF NEW.reviewed_by IS DISTINCT FROM NULLIF(current_setting('tpay.microfinance_actor_id',true),'')::uuid THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ACTOR_CONTEXT_MISMATCH';
    END IF;
    IF NEW.reviewed_by IS NULL OR NEW.reviewed_by=v_submitted_by OR NEW.reviewed_by=v_signatory THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_REVIEWER_INDEPENDENCE_REQUIRED';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM community_tontine_role_grants g
      WHERE g.organization_id=NEW.organization_id
        AND g.group_id=NEW.tontine_group_id
        AND g.actor_id=NEW.reviewed_by
        AND g.role IN ('FOUNDER','COMMUNITY_ADMIN')
        AND g.revoked_at IS NULL AND g.valid_from<=clock_timestamp() AND g.expires_at>clock_timestamp()
    ) THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_COMMUNITY_ADMIN_REQUIRED';
    END IF;
    IF length(btrim(coalesce(NEW.review_reason,'')))=0 THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_DOCUMENT_REVIEW_REASON_REQUIRED';
    END IF;
    IF NOT (OLD.review_status='PENDING' AND NEW.review_status IN ('VERIFIED','REJECTED')) THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_PARTNER_DOCUMENT_REVIEW_TRANSITION_DENIED';
    END IF;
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
  IF NEW.review_status IN ('VERIFIED','REJECTED')
    AND (NEW.reviewed_by IS NULL OR NEW.reviewed_at IS NULL) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_PARTNER_DOCUMENT_REVIEWER_REQUIRED';
  END IF;
  RETURN NEW;
END $$;
