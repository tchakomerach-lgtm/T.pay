-- 157: durable, actor-bound private-document upload intents for partner onboarding.
-- Object bytes stay in private R2. PostgreSQL stores only the intent and verified metadata.
CREATE TABLE IF NOT EXISTS community_tontine_mf_partner_upload_intents (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  tontine_group_id uuid NOT NULL,
  microfinance_id uuid NOT NULL,
  onboarding_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  idempotency_key varchar(128) NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{12,128}$'),
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  document_type text NOT NULL CHECK (document_type IN
    ('LICENSE','REGISTRATION_CERTIFICATE','SIGNATORY_MANDATE','CONTRACT_SIGNED','TAX_DOCUMENT','OTHER')),
  media_type text NOT NULL CHECK (media_type IN ('application/pdf','image/jpeg','image/png')),
  declared_size_bytes bigint NOT NULL CHECK (declared_size_bytes BETWEEN 1 AND 15728640),
  status text NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED','UPLOADED','FINALIZED','EXPIRED')),
  private_object_ref text,
  content_sha256 char(64),
  actual_size_bytes bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  uploaded_at timestamptz,
  finalized_at timestamptz,
  UNIQUE (organization_id,actor_id,idempotency_key),
  UNIQUE (organization_id,tontine_group_id,id),
  FOREIGN KEY (organization_id,tontine_group_id,onboarding_id)
    REFERENCES community_tontine_mf_partner_onboarding(organization_id,tontine_group_id,id) ON DELETE RESTRICT,
  CHECK (expires_at > created_at),
  CHECK (content_sha256 IS NULL OR content_sha256 ~ '^[a-f0-9]{64}$'),
  CHECK (private_object_ref IS NULL OR
    (length(btrim(private_object_ref)) BETWEEN 1 AND 1024 AND private_object_ref !~* '^https?://')),
  CHECK (
    (status='RESERVED' AND private_object_ref IS NULL AND content_sha256 IS NULL AND actual_size_bytes IS NULL AND uploaded_at IS NULL AND finalized_at IS NULL)
    OR (status='UPLOADED' AND private_object_ref IS NOT NULL AND content_sha256 IS NOT NULL AND actual_size_bytes BETWEEN 1 AND 15728640 AND uploaded_at IS NOT NULL AND finalized_at IS NULL)
    OR (status='FINALIZED' AND private_object_ref IS NOT NULL AND content_sha256 IS NOT NULL AND actual_size_bytes BETWEEN 1 AND 15728640 AND uploaded_at IS NOT NULL AND finalized_at IS NOT NULL)
    OR (status='EXPIRED' AND private_object_ref IS NULL AND content_sha256 IS NULL AND actual_size_bytes IS NULL AND uploaded_at IS NULL AND finalized_at IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS ix_community_tontine_mf_upload_intents_expiry
  ON community_tontine_mf_partner_upload_intents(status,expires_at)
  WHERE status IN ('RESERVED','UPLOADED');
CREATE UNIQUE INDEX IF NOT EXISTS uq_community_tontine_mf_upload_intent_object
  ON community_tontine_mf_partner_upload_intents(private_object_ref)
  WHERE private_object_ref IS NOT NULL;

ALTER TABLE community_tontine_mf_partner_upload_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_tontine_mf_partner_upload_intents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS community_tontine_mf_partner_upload_intents_actor_scope
  ON community_tontine_mf_partner_upload_intents;
CREATE POLICY community_tontine_mf_partner_upload_intents_actor_scope
ON community_tontine_mf_partner_upload_intents
USING (
  organization_id=public.tpay_current_organization_id()
  AND actor_id=NULLIF(current_setting('tpay.microfinance_actor_id',true),'')::uuid
  AND EXISTS (
    SELECT 1 FROM community_tontine_mf_access a
    WHERE a.organization_id=community_tontine_mf_partner_upload_intents.organization_id
      AND a.tontine_group_id=community_tontine_mf_partner_upload_intents.tontine_group_id
      AND a.microfinance_id=community_tontine_mf_partner_upload_intents.microfinance_id
      AND a.actor_id=community_tontine_mf_partner_upload_intents.actor_id
      AND a.role='branch_manager' AND a.status='active'
      AND (a.expires_at IS NULL OR a.expires_at>now())
  )
)
WITH CHECK (
  organization_id=public.tpay_current_organization_id()
  AND actor_id=NULLIF(current_setting('tpay.microfinance_actor_id',true),'')::uuid
  AND EXISTS (
    SELECT 1 FROM community_tontine_mf_access a
    WHERE a.organization_id=community_tontine_mf_partner_upload_intents.organization_id
      AND a.tontine_group_id=community_tontine_mf_partner_upload_intents.tontine_group_id
      AND a.microfinance_id=community_tontine_mf_partner_upload_intents.microfinance_id
      AND a.actor_id=community_tontine_mf_partner_upload_intents.actor_id
      AND a.role='branch_manager' AND a.status='active'
      AND (a.expires_at IS NULL OR a.expires_at>now())
  )
);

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
      AND (a.expires_at IS NULL OR a.expires_at>now())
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
      OR NEW.content_sha256 IS NOT NULL OR NEW.actual_size_bytes IS NOT NULL THEN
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
  IF OLD.status='RESERVED' AND NEW.status='UPLOADED' THEN
    IF OLD.expires_at<=now() OR NEW.private_object_ref IS NULL
      OR NEW.content_sha256 IS NULL OR NEW.actual_size_bytes IS NULL
      OR NEW.actual_size_bytes<>NEW.declared_size_bytes OR NEW.uploaded_at IS NULL THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_UPLOAD_INVALID';
    END IF;
  ELSIF OLD.status='RESERVED' AND NEW.status='EXPIRED' THEN
    IF OLD.expires_at>now() THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_NOT_EXPIRED'; END IF;
  ELSIF OLD.status='UPLOADED' AND NEW.status='FINALIZED' THEN
    IF NEW.private_object_ref IS DISTINCT FROM OLD.private_object_ref
      OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256
      OR NEW.actual_size_bytes IS DISTINCT FROM OLD.actual_size_bytes
      OR NEW.uploaded_at IS DISTINCT FROM OLD.uploaded_at
      OR NEW.finalized_at IS NULL THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_FINALIZATION_INVALID';
    END IF;
  ELSE
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_UPLOAD_INTENT_TRANSITION_DENIED';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS community_tontine_mf_partner_upload_intent_guard
  ON community_tontine_mf_partner_upload_intents;
CREATE TRIGGER community_tontine_mf_partner_upload_intent_guard
BEFORE INSERT OR UPDATE OR DELETE ON community_tontine_mf_partner_upload_intents
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_partner_upload_intent_guard();

COMMENT ON TABLE community_tontine_mf_partner_upload_intents IS
  'Durable idempotent upload reservations. R2 object references are private metadata and must never be returned to clients or written to audit logs.';
