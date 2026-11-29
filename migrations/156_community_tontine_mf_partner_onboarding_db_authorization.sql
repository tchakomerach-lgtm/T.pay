-- 156: enforce partner-onboarding actor permissions and document lifecycle inside PostgreSQL.
-- Defense in depth: HTTP/service authorization is not the only barrier to writes.

CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_onboarding_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_DELETE_FORBIDDEN';
  END IF;

  IF TG_OP='INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_MUST_START_DRAFT';
    END IF;
    IF NEW.last_actor_id IS DISTINCT FROM NEW.submitted_by THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_CREATOR_MISMATCH';
    END IF;
    IF NEW.last_actor_id IS DISTINCT FROM NULLIF(current_setting('tpay.microfinance_actor_id',true),'')::uuid THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ACTOR_CONTEXT_MISMATCH';
    END IF;
    IF NEW.organization_id IS DISTINCT FROM public.tpay_current_organization_id() THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ORGANIZATION_SCOPE_DENIED';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM community_tontine_mf_access a
      WHERE a.organization_id=NEW.organization_id
        AND a.tontine_group_id=NEW.tontine_group_id
        AND a.microfinance_id=NEW.microfinance_id
        AND a.actor_id=NEW.submitted_by
        AND a.role='branch_manager' AND a.status='active'
        AND (a.expires_at IS NULL OR a.expires_at>now())
    ) THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.last_actor_id IS NULL THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_ACTOR_REQUIRED';
  END IF;
  IF NEW.last_actor_id IS DISTINCT FROM NULLIF(current_setting('tpay.microfinance_actor_id',true),'')::uuid THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ACTOR_CONTEXT_MISMATCH';
  END IF;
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

  -- The signed agreement and signatory become immutable as soon as the application leaves DRAFT.
  IF OLD.status <> 'DRAFT' AND (
    NEW.contract_version IS DISTINCT FROM OLD.contract_version
    OR NEW.contract_sha256 IS DISTINCT FROM OLD.contract_sha256
    OR NEW.contract_document_ref IS DISTINCT FROM OLD.contract_document_ref
    OR NEW.partner_signatory_actor_id IS DISTINCT FROM OLD.partner_signatory_actor_id
    OR NEW.partner_signed_at IS DISTINCT FROM OLD.partner_signed_at
    OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
  ) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_CONTRACT_IMMUTABLE_AFTER_SUBMISSION';
  END IF;

  IF NEW.status IS NOT DISTINCT FROM OLD.status
    AND NEW.decision_reason IS DISTINCT FROM OLD.decision_reason THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_DECISION_REASON_IMMUTABLE';
  END IF;
  IF OLD.community_approved_by IS NOT NULL AND (
    NEW.community_approved_by IS DISTINCT FROM OLD.community_approved_by
    OR NEW.community_approved_at IS DISTINCT FROM OLD.community_approved_at
  ) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_APPROVAL_EVIDENCE_IMMUTABLE';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status='DRAFT' AND NEW.status='SUBMITTED')
    OR (OLD.status='SUBMITTED' AND NEW.status IN ('UNDER_REVIEW','REJECTED'))
    OR (OLD.status='UNDER_REVIEW' AND NEW.status IN ('APPROVED','REJECTED'))
    OR (OLD.status='APPROVED' AND NEW.status IN ('SUSPENDED','REVOKED'))
    OR (OLD.status='SUSPENDED' AND NEW.status IN ('UNDER_REVIEW','REVOKED'))
  ) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_TRANSITION_DENIED';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status='SUBMITTED' THEN
      IF NEW.last_actor_id IS DISTINCT FROM NEW.submitted_by THEN
        RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_SUBMITTER_MISMATCH';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM community_tontine_mf_access a
        WHERE a.organization_id=NEW.organization_id
          AND a.tontine_group_id=NEW.tontine_group_id
          AND a.microfinance_id=NEW.microfinance_id
          AND a.actor_id=NEW.last_actor_id
          AND a.role='branch_manager' AND a.status='active'
          AND (a.expires_at IS NULL OR a.expires_at>now())
      ) THEN
        RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED';
      END IF;
    ELSE
      IF NEW.last_actor_id=NEW.submitted_by
        OR NEW.last_actor_id=NEW.partner_signatory_actor_id THEN
        RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_REVIEWER_INDEPENDENCE_REQUIRED';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM community_tontine_role_grants g
        WHERE g.organization_id=NEW.organization_id
          AND g.group_id=NEW.tontine_group_id
          AND g.actor_id=NEW.last_actor_id
          AND g.role IN ('FOUNDER','COMMUNITY_ADMIN')
          AND g.revoked_at IS NULL AND g.valid_from<=now() AND g.expires_at>now()
      ) THEN
        RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_COMMUNITY_ADMIN_REQUIRED';
      END IF;
    END IF;
  END IF;

  IF NEW.status='APPROVED' AND OLD.status IS DISTINCT FROM 'APPROVED' THEN
    IF NEW.community_approved_by IS NULL OR NEW.community_approved_by<>NEW.last_actor_id
      OR NEW.community_approved_by=NEW.submitted_by
      OR NEW.community_approved_by=NEW.partner_signatory_actor_id THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_COMMUNITY_APPROVER_INDEPENDENT_REQUIRED';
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
    IF v_status<>'DRAFT' THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_DOCUMENT_UPLOAD_DRAFT_ONLY';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM community_tontine_mf_access a
      WHERE a.organization_id=NEW.organization_id
        AND a.tontine_group_id=NEW.tontine_group_id
        AND a.microfinance_id=v_microfinance_id
        AND a.actor_id=NEW.uploaded_by
        AND a.role='branch_manager' AND a.status='active'
        AND (a.expires_at IS NULL OR a.expires_at>now())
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
    OR NEW.uploaded_at IS DISTINCT FROM OLD.uploaded_at THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_PARTNER_DOCUMENT_EVIDENCE_IMMUTABLE';
  END IF;

  IF NEW.review_status IS DISTINCT FROM OLD.review_status THEN
    IF v_status<>'UNDER_REVIEW' THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_DOCUMENT_REVIEW_REQUIRES_UNDER_REVIEW';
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
        AND g.revoked_at IS NULL AND g.valid_from<=now() AND g.expires_at>now()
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

DROP TRIGGER IF EXISTS community_tontine_mf_partner_document_guard ON community_tontine_mf_partner_documents;
CREATE TRIGGER community_tontine_mf_partner_document_guard
BEFORE INSERT OR UPDATE OR DELETE ON community_tontine_mf_partner_documents
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_partner_document_guard();


-- Replace organization-only policies with partner-or-community-role isolation.
-- The partner path is actor-bound; community governance roles may review all partners in their group.
DROP POLICY IF EXISTS community_tontine_mf_partner_onboarding_organization_scope ON community_tontine_mf_partner_onboarding;
DROP POLICY IF EXISTS community_tontine_mf_partner_onboarding_actor_scope ON community_tontine_mf_partner_onboarding;
CREATE POLICY community_tontine_mf_partner_onboarding_actor_scope ON community_tontine_mf_partner_onboarding
USING (
  organization_id=public.tpay_current_organization_id()
  AND (
    EXISTS (
      SELECT 1 FROM community_tontine_mf_access a
      WHERE a.organization_id=community_tontine_mf_partner_onboarding.organization_id
        AND a.tontine_group_id=community_tontine_mf_partner_onboarding.tontine_group_id
        AND a.microfinance_id=community_tontine_mf_partner_onboarding.microfinance_id
        AND a.actor_id=NULLIF(current_setting('tpay.microfinance_actor_id',true),'')::uuid
        AND a.role='branch_manager' AND a.status='active'
        AND (a.expires_at IS NULL OR a.expires_at>now())
    )
    OR EXISTS (
      SELECT 1 FROM community_tontine_role_grants g
      WHERE g.organization_id=community_tontine_mf_partner_onboarding.organization_id
        AND g.group_id=community_tontine_mf_partner_onboarding.tontine_group_id
        AND g.actor_id=NULLIF(current_setting('tpay.microfinance_actor_id',true),'')::uuid
        AND g.role IN ('FOUNDER','COMMUNITY_ADMIN')
        AND g.revoked_at IS NULL AND g.valid_from<=now() AND g.expires_at>now()
    )
  )
)
WITH CHECK (
  organization_id=public.tpay_current_organization_id()
  AND (
    EXISTS (
      SELECT 1 FROM community_tontine_mf_access a
      WHERE a.organization_id=community_tontine_mf_partner_onboarding.organization_id
        AND a.tontine_group_id=community_tontine_mf_partner_onboarding.tontine_group_id
        AND a.microfinance_id=community_tontine_mf_partner_onboarding.microfinance_id
        AND a.actor_id=NULLIF(current_setting('tpay.microfinance_actor_id',true),'')::uuid
        AND a.role='branch_manager' AND a.status='active'
        AND (a.expires_at IS NULL OR a.expires_at>now())
    )
    OR EXISTS (
      SELECT 1 FROM community_tontine_role_grants g
      WHERE g.organization_id=community_tontine_mf_partner_onboarding.organization_id
        AND g.group_id=community_tontine_mf_partner_onboarding.tontine_group_id
        AND g.actor_id=NULLIF(current_setting('tpay.microfinance_actor_id',true),'')::uuid
        AND g.role IN ('FOUNDER','COMMUNITY_ADMIN')
        AND g.revoked_at IS NULL AND g.valid_from<=now() AND g.expires_at>now()
    )
  )
);

DROP POLICY IF EXISTS community_tontine_mf_partner_documents_organization_scope ON community_tontine_mf_partner_documents;
DROP POLICY IF EXISTS community_tontine_mf_partner_documents_actor_scope ON community_tontine_mf_partner_documents;
CREATE POLICY community_tontine_mf_partner_documents_actor_scope ON community_tontine_mf_partner_documents
USING (
  organization_id=public.tpay_current_organization_id()
  AND EXISTS (
    SELECT 1 FROM community_tontine_mf_partner_onboarding o
    WHERE o.organization_id=community_tontine_mf_partner_documents.organization_id
      AND o.tontine_group_id=community_tontine_mf_partner_documents.tontine_group_id
      AND o.id=community_tontine_mf_partner_documents.onboarding_id
  )
)
WITH CHECK (
  organization_id=public.tpay_current_organization_id()
  AND EXISTS (
    SELECT 1 FROM community_tontine_mf_partner_onboarding o
    WHERE o.organization_id=community_tontine_mf_partner_documents.organization_id
      AND o.tontine_group_id=community_tontine_mf_partner_documents.tontine_group_id
      AND o.id=community_tontine_mf_partner_documents.onboarding_id
  )
);

DROP POLICY IF EXISTS community_tontine_mf_partner_onboarding_audit_organization_scope ON community_tontine_mf_partner_onboarding_audit;
DROP POLICY IF EXISTS community_tontine_mf_partner_onboarding_audit_actor_scope ON community_tontine_mf_partner_onboarding_audit;
CREATE POLICY community_tontine_mf_partner_onboarding_audit_actor_scope ON community_tontine_mf_partner_onboarding_audit
USING (
  organization_id=public.tpay_current_organization_id()
  AND EXISTS (
    SELECT 1 FROM community_tontine_mf_partner_onboarding o
    WHERE o.organization_id=community_tontine_mf_partner_onboarding_audit.organization_id
      AND o.tontine_group_id=community_tontine_mf_partner_onboarding_audit.tontine_group_id
      AND o.id=community_tontine_mf_partner_onboarding_audit.onboarding_id
  )
)
WITH CHECK (
  organization_id=public.tpay_current_organization_id()
  AND EXISTS (
    SELECT 1 FROM community_tontine_mf_partner_onboarding o
    WHERE o.organization_id=community_tontine_mf_partner_onboarding_audit.organization_id
      AND o.tontine_group_id=community_tontine_mf_partner_onboarding_audit.tontine_group_id
      AND o.id=community_tontine_mf_partner_onboarding_audit.onboarding_id
  )
);


-- Audit rows may only be emitted by the lifecycle/document triggers, never forged by API callers.
CREATE OR REPLACE FUNCTION public.community_tontine_mf_partner_audit_insert_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth()<2 THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_AUDIT_TRIGGER_INSERT_ONLY';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS community_tontine_mf_partner_audit_insert_guard ON community_tontine_mf_partner_onboarding_audit;
CREATE TRIGGER community_tontine_mf_partner_audit_insert_guard
BEFORE INSERT ON community_tontine_mf_partner_onboarding_audit
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_partner_audit_insert_guard();
