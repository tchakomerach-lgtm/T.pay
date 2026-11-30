-- Migration 158 is immutable. This patch updates databases that already applied it.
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
  IF NOT FOUND OR v_status<>'DRAFT' THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ONBOARDING_NOT_EDITABLE';
  END IF;

  IF TG_OP='INSERT' THEN
    IF NEW.status<>'RESERVED' OR NEW.private_object_ref IS NOT NULL
      OR NEW.content_sha256 IS NOT NULL OR NEW.actual_size_bytes IS NOT NULL
      OR NEW.upload_attempt_id IS NOT NULL OR NEW.lease_expires_at IS NOT NULL THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_MUST_START_RESERVED';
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


COMMENT ON FUNCTION public.community_tontine_mf_partner_upload_intent_guard() IS
  'Enforces immutable upload intent scope, branch-manager authorization, wall-clock lease expiry, fencing-token reclaim and one-way finalization.';
