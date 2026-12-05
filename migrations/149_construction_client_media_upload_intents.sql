-- BTP-013 tranche 2: durable upload intents and server-verified media lifecycle.
CREATE TABLE IF NOT EXISTS construction_client_media_upload_intents (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  media_type text NOT NULL CHECK (media_type IN ('photo','video','model_3d','plan')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 180),
  declared_mime_type text NOT NULL CHECK (declared_mime_type IN ('image/jpeg','image/png','image/webp','video/mp4','video/webm','model/gltf-binary','model/gltf+json','application/pdf')),
  declared_byte_size bigint NOT NULL CHECK (declared_byte_size > 0 AND declared_byte_size <= 536870912),
  private_object_key text NOT NULL UNIQUE CHECK (length(btrim(private_object_key)) BETWEEN 1 AND 512),
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 12 AND 128),
  requested_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'created' CHECK (status IN ('created','uploaded','verified','rejected','expired')),
  actual_mime_type text CHECK (actual_mime_type IN ('image/jpeg','image/png','image/webp','video/mp4','video/webm','model/gltf-binary','model/gltf+json','application/pdf')),
  actual_byte_size bigint CHECK (actual_byte_size > 0 AND actual_byte_size <= 536870912),
  sha256 char(64) CHECK (sha256 IS NULL OR sha256 ~ '^[a-f0-9]{64}$'),
  media_publication_id uuid,
  rejection_code text CHECK (rejection_code IS NULL OR length(rejection_code) BETWEEN 1 AND 80),
  expires_at timestamptz NOT NULL,
  uploaded_at timestamptz,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,organization_id,project_id)
    REFERENCES construction_projects(tenant_id,organization_id,id) ON DELETE RESTRICT,
  UNIQUE (tenant_id,organization_id,id),
  UNIQUE (tenant_id,organization_id,requested_by,idempotency_key),
  CHECK (expires_at > created_at),
  CHECK (
    (status IN ('created','expired') AND actual_mime_type IS NULL AND actual_byte_size IS NULL AND sha256 IS NULL AND verified_at IS NULL)
    OR (status='uploaded' AND uploaded_at IS NOT NULL AND actual_mime_type IS NULL AND sha256 IS NULL AND verified_at IS NULL)
    OR (status='verified' AND uploaded_at IS NOT NULL AND actual_mime_type IS NOT NULL AND actual_byte_size IS NOT NULL AND sha256 IS NOT NULL AND verified_at IS NOT NULL)
    OR (status='rejected' AND rejection_code IS NOT NULL AND verified_at IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_construction_media_upload_expiry
 ON construction_client_media_upload_intents(status,expires_at)
 WHERE status IN ('created','uploaded');
CREATE INDEX IF NOT EXISTS idx_construction_media_upload_project
 ON construction_client_media_upload_intents(tenant_id,organization_id,project_id,created_at DESC);

ALTER TABLE construction_client_media_upload_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE construction_client_media_upload_intents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS construction_client_media_upload_intents_tenant_org_scope ON construction_client_media_upload_intents;
CREATE POLICY construction_client_media_upload_intents_tenant_org_scope
 ON construction_client_media_upload_intents
 USING (tenant_id=public.tpay_current_tenant_id() AND organization_id=public.tpay_current_organization_id())
 WITH CHECK (tenant_id=public.tpay_current_tenant_id() AND organization_id=public.tpay_current_organization_id());

CREATE OR REPLACE FUNCTION enforce_construction_media_upload_transition()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
   IF NEW.id<>OLD.id OR NEW.tenant_id<>OLD.tenant_id OR NEW.organization_id<>OLD.organization_id
      OR NEW.project_id<>OLD.project_id OR NEW.private_object_key<>OLD.private_object_key
      OR NEW.requested_by<>OLD.requested_by OR NEW.idempotency_key<>OLD.idempotency_key
      OR NEW.declared_mime_type<>OLD.declared_mime_type OR NEW.declared_byte_size<>OLD.declared_byte_size
      OR NEW.media_type<>OLD.media_type THEN
     RAISE EXCEPTION 'BTP_MEDIA_UPLOAD_INTENT_IMMUTABLE_FIELDS';
   END IF;
   IF NEW.status<>OLD.status AND NOT (
     (OLD.status='created' AND NEW.status IN ('uploaded','rejected','expired')) OR
     (OLD.status='uploaded' AND NEW.status IN ('verified','rejected','expired'))
   ) THEN RAISE EXCEPTION 'BTP_MEDIA_UPLOAD_TRANSITION_INVALID'; END IF;
   IF OLD.status IN ('verified','rejected','expired') AND NEW.status<>OLD.status THEN
     RAISE EXCEPTION 'BTP_MEDIA_UPLOAD_TERMINAL_STATE';
   END IF;
 END IF;
 NEW.updated_at=now();
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_media_upload_transition ON construction_client_media_upload_intents;
CREATE TRIGGER trg_construction_media_upload_transition
BEFORE UPDATE ON construction_client_media_upload_intents
FOR EACH ROW EXECUTE FUNCTION enforce_construction_media_upload_transition();

COMMENT ON TABLE construction_client_media_upload_intents IS 'Private object upload intents; only server-side byte inspection can move an intent to verified. Object keys and provider URLs are never client-facing.';
