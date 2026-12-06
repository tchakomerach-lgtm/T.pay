-- BTP-015 tranche 2: bounded verification leases and immutable scan evidence.
-- This migration establishes durable database primitives. It does not activate
-- object storage, ClamAV, or an API verification route by itself.

ALTER TABLE construction_client_media_upload_intents
  ADD COLUMN IF NOT EXISTS scan_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS scan_lease_token_hash char(64),
  ADD COLUMN IF NOT EXISTS scan_lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS scan_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS scanner_engine text,
  ADD COLUMN IF NOT EXISTS scanner_verdict text,
  ADD COLUMN IF NOT EXISTS scanner_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS scanner_signature text;

ALTER TABLE construction_client_media_upload_intents
  ADD CONSTRAINT construction_media_scan_attempts_bounded
  CHECK (scan_attempts BETWEEN 0 AND 10);

ALTER TABLE construction_client_media_upload_intents
  ADD CONSTRAINT construction_media_scan_lease_pair
  CHECK (
    (scan_lease_token_hash IS NULL AND scan_lease_expires_at IS NULL)
    OR
    (scan_lease_token_hash IS NOT NULL AND scan_lease_token_hash ~ '^[a-f0-9]{64}

ALTER TABLE construction_client_media_upload_intents
  ADD CONSTRAINT construction_media_scan_verdict_allowed
  CHECK (scanner_verdict IS NULL OR scanner_verdict IN ('clean','infected'));

ALTER TABLE construction_client_media_upload_intents
  DROP CONSTRAINT construction_media_upload_lifecycle_consistent;

ALTER TABLE construction_client_media_upload_intents
  ADD CONSTRAINT construction_media_upload_lifecycle_consistent
  CHECK (
    (status IN ('created','expired') AND actual_mime_type IS NULL AND actual_byte_size IS NULL AND sha256 IS NULL AND verified_at IS NULL)
    OR (status='uploaded' AND uploaded_at IS NOT NULL AND actual_mime_type IS NULL AND actual_byte_size IS NULL AND sha256 IS NULL AND verified_at IS NULL)
    OR (status='quarantined' AND uploaded_at IS NOT NULL AND actual_mime_type IS NOT NULL AND actual_byte_size IS NOT NULL AND sha256 IS NOT NULL AND verified_at IS NULL)
    OR (status='verified' AND uploaded_at IS NOT NULL AND actual_mime_type IS NOT NULL AND actual_byte_size IS NOT NULL AND sha256 IS NOT NULL
        AND verified_at IS NOT NULL AND scanner_verdict='clean' AND scanner_engine IS NOT NULL
        AND length(btrim(scanner_engine)) BETWEEN 1 AND 120 AND scanner_completed_at IS NOT NULL
        AND scan_lease_token_hash IS NULL AND scan_lease_expires_at IS NULL)
    OR (status='rejected' AND rejection_code IS NOT NULL AND verified_at IS NULL)
  );

CREATE TABLE construction_client_media_scan_audit (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  upload_intent_id uuid NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number BETWEEN 1 AND 10),
  event_type text NOT NULL CHECK (event_type IN ('claimed','clean','infected','failed','lease_expired')),
  lease_token_hash char(64) CHECK (lease_token_hash IS NULL OR lease_token_hash ~ '^[a-f0-9]{64}$'),
  object_sha256 char(64) CHECK (object_sha256 IS NULL OR object_sha256 ~ '^[a-f0-9]{64}$'),
  object_byte_size bigint CHECK (object_byte_size IS NULL OR object_byte_size > 0),
  detected_mime_type text,
  scanner_engine text,
  scanner_signature text,
  error_code text CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 100),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id,organization_id,upload_intent_id)
    REFERENCES construction_client_media_upload_intents(tenant_id,organization_id,id) ON DELETE RESTRICT,
  UNIQUE (tenant_id,organization_id,upload_intent_id,attempt_number,event_type),
  CHECK (
    (event_type='claimed' AND lease_token_hash IS NOT NULL AND error_code IS NULL)
    OR
    (event_type IN ('clean','infected') AND object_sha256 IS NOT NULL AND object_byte_size IS NOT NULL
      AND detected_mime_type IS NOT NULL AND scanner_engine IS NOT NULL AND lease_token_hash IS NOT NULL)
    OR
    (event_type IN ('failed','lease_expired') AND error_code IS NOT NULL)
  )
);

CREATE INDEX idx_construction_media_scan_audit_intent
  ON construction_client_media_scan_audit(tenant_id,organization_id,upload_intent_id,occurred_at DESC);

ALTER TABLE construction_client_media_scan_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE construction_client_media_scan_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY construction_client_media_scan_audit_tenant_org_scope
  ON construction_client_media_scan_audit
  USING (tenant_id=public.tpay_current_tenant_id() AND organization_id=public.tpay_current_organization_id())
  WITH CHECK (tenant_id=public.tpay_current_tenant_id() AND organization_id=public.tpay_current_organization_id());

CREATE OR REPLACE FUNCTION prevent_construction_media_scan_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'BTP_MEDIA_SCAN_AUDIT_IMMUTABLE';
END;
$$;

CREATE TRIGGER trg_construction_media_scan_audit_immutable
BEFORE UPDATE OR DELETE ON construction_client_media_scan_audit
FOR EACH ROW EXECUTE FUNCTION prevent_construction_media_scan_audit_mutation();

COMMENT ON TABLE construction_client_media_scan_audit IS
  'Append-only evidence of server-side media scan attempts. Never contains object bytes, signed URLs, credentials, or client-provided verdicts.';
COMMENT ON COLUMN construction_client_media_upload_intents.scan_lease_token_hash IS
  'SHA-256 of a server-generated one-time lease token; raw token must never be persisted or logged.';
COMMENT ON COLUMN construction_client_media_upload_intents.scanner_verdict IS
  'Only clean permits verified state. Infected rejects; unavailable/error leaves the object quarantined for a bounded retry.';


-- Extend the existing transition guard so terminal scan evidence cannot be
-- rewritten after verification, rejection, or expiry.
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

   IF NEW.status='verified' AND OLD.status<>'verified'
      AND current_setting('tpay.media_verification_context',true) IS DISTINCT FROM 'server_verified' THEN
     RAISE EXCEPTION 'BTP_MEDIA_VERIFICATION_SERVER_ONLY';
   END IF;

   IF NEW.status<>OLD.status AND NOT (
     (OLD.status='created' AND NEW.status IN ('uploaded','rejected','expired')) OR
     (OLD.status='uploaded' AND NEW.status IN ('quarantined','rejected','expired')) OR
     (OLD.status='quarantined' AND NEW.status IN ('verified','rejected','expired'))
   ) THEN RAISE EXCEPTION 'BTP_MEDIA_UPLOAD_TRANSITION_INVALID'; END IF;

   IF OLD.status IN ('verified','rejected','expired') AND (
     NEW.status<>OLD.status OR
     NEW.actual_mime_type IS DISTINCT FROM OLD.actual_mime_type OR
     NEW.actual_byte_size IS DISTINCT FROM OLD.actual_byte_size OR
     NEW.sha256 IS DISTINCT FROM OLD.sha256 OR
     NEW.verified_at IS DISTINCT FROM OLD.verified_at OR
     NEW.uploaded_at IS DISTINCT FROM OLD.uploaded_at OR
     NEW.rejection_code IS DISTINCT FROM OLD.rejection_code OR
     NEW.scan_attempts IS DISTINCT FROM OLD.scan_attempts OR
     NEW.scan_lease_token_hash IS DISTINCT FROM OLD.scan_lease_token_hash OR
     NEW.scan_lease_expires_at IS DISTINCT FROM OLD.scan_lease_expires_at OR
     NEW.scan_started_at IS DISTINCT FROM OLD.scan_started_at OR
     NEW.scanner_engine IS DISTINCT FROM OLD.scanner_engine OR
     NEW.scanner_verdict IS DISTINCT FROM OLD.scanner_verdict OR
     NEW.scanner_completed_at IS DISTINCT FROM OLD.scanner_completed_at OR
     NEW.scanner_signature IS DISTINCT FROM OLD.scanner_signature
   ) THEN
     RAISE EXCEPTION 'BTP_MEDIA_UPLOAD_TERMINAL_STATE';
   END IF;
 END IF;
 NEW.updated_at=now();
 RETURN NEW;
END;
$$;

      AND scan_lease_expires_at IS NOT NULL AND scan_started_at IS NOT NULL)
  );

CREATE INDEX idx_construction_media_scan_claim
  ON construction_client_media_upload_intents(scan_lease_expires_at,updated_at)
  WHERE status='quarantined' AND scan_attempts < 10;

ALTER TABLE construction_client_media_upload_intents
  ADD CONSTRAINT construction_media_scan_verdict_allowed
  CHECK (scanner_verdict IS NULL OR scanner_verdict IN ('clean','infected'));

ALTER TABLE construction_client_media_upload_intents
  DROP CONSTRAINT construction_media_upload_lifecycle_consistent;

ALTER TABLE construction_client_media_upload_intents
  ADD CONSTRAINT construction_media_upload_lifecycle_consistent
  CHECK (
    (status IN ('created','expired') AND actual_mime_type IS NULL AND actual_byte_size IS NULL AND sha256 IS NULL AND verified_at IS NULL)
    OR (status='uploaded' AND uploaded_at IS NOT NULL AND actual_mime_type IS NULL AND actual_byte_size IS NULL AND sha256 IS NULL AND verified_at IS NULL)
    OR (status='quarantined' AND uploaded_at IS NOT NULL AND actual_mime_type IS NOT NULL AND actual_byte_size IS NOT NULL AND sha256 IS NOT NULL AND verified_at IS NULL)
    OR (status='verified' AND uploaded_at IS NOT NULL AND actual_mime_type IS NOT NULL AND actual_byte_size IS NOT NULL AND sha256 IS NOT NULL
        AND verified_at IS NOT NULL AND scanner_verdict='clean' AND scanner_engine IS NOT NULL
        AND length(btrim(scanner_engine)) BETWEEN 1 AND 120 AND scanner_completed_at IS NOT NULL
        AND scan_lease_token_hash IS NULL AND scan_lease_expires_at IS NULL)
    OR (status='rejected' AND rejection_code IS NOT NULL AND verified_at IS NULL)
  );

CREATE TABLE construction_client_media_scan_audit (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  upload_intent_id uuid NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number BETWEEN 1 AND 10),
  event_type text NOT NULL CHECK (event_type IN ('claimed','clean','infected','failed','lease_expired')),
  lease_token_hash char(64) CHECK (lease_token_hash IS NULL OR lease_token_hash ~ '^[a-f0-9]{64}$'),
  object_sha256 char(64) CHECK (object_sha256 IS NULL OR object_sha256 ~ '^[a-f0-9]{64}$'),
  object_byte_size bigint CHECK (object_byte_size IS NULL OR object_byte_size > 0),
  detected_mime_type text,
  scanner_engine text,
  scanner_signature text,
  error_code text CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 100),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id,organization_id,upload_intent_id)
    REFERENCES construction_client_media_upload_intents(tenant_id,organization_id,id) ON DELETE RESTRICT,
  UNIQUE (tenant_id,organization_id,upload_intent_id,attempt_number,event_type),
  CHECK (
    (event_type='claimed' AND lease_token_hash IS NOT NULL AND error_code IS NULL)
    OR
    (event_type IN ('clean','infected') AND object_sha256 IS NOT NULL AND object_byte_size IS NOT NULL
      AND detected_mime_type IS NOT NULL AND scanner_engine IS NOT NULL AND lease_token_hash IS NOT NULL)
    OR
    (event_type IN ('failed','lease_expired') AND error_code IS NOT NULL)
  )
);

CREATE INDEX idx_construction_media_scan_audit_intent
  ON construction_client_media_scan_audit(tenant_id,organization_id,upload_intent_id,occurred_at DESC);

ALTER TABLE construction_client_media_scan_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE construction_client_media_scan_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY construction_client_media_scan_audit_tenant_org_scope
  ON construction_client_media_scan_audit
  USING (tenant_id=public.tpay_current_tenant_id() AND organization_id=public.tpay_current_organization_id())
  WITH CHECK (tenant_id=public.tpay_current_tenant_id() AND organization_id=public.tpay_current_organization_id());

CREATE OR REPLACE FUNCTION prevent_construction_media_scan_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'BTP_MEDIA_SCAN_AUDIT_IMMUTABLE';
END;
$$;

CREATE TRIGGER trg_construction_media_scan_audit_immutable
BEFORE UPDATE OR DELETE ON construction_client_media_scan_audit
FOR EACH ROW EXECUTE FUNCTION prevent_construction_media_scan_audit_mutation();

COMMENT ON TABLE construction_client_media_scan_audit IS
  'Append-only evidence of server-side media scan attempts. Never contains object bytes, signed URLs, credentials, or client-provided verdicts.';
COMMENT ON COLUMN construction_client_media_upload_intents.scan_lease_token_hash IS
  'SHA-256 of a server-generated one-time lease token; raw token must never be persisted or logged.';
COMMENT ON COLUMN construction_client_media_upload_intents.scanner_verdict IS
  'Only clean permits verified state. Infected rejects; unavailable/error leaves the object quarantined for a bounded retry.';


-- Extend the existing transition guard so terminal scan evidence cannot be
-- rewritten after verification, rejection, or expiry.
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

   IF NEW.status='verified' AND OLD.status<>'verified'
      AND current_setting('tpay.media_verification_context',true) IS DISTINCT FROM 'server_verified' THEN
     RAISE EXCEPTION 'BTP_MEDIA_VERIFICATION_SERVER_ONLY';
   END IF;

   IF NEW.status<>OLD.status AND NOT (
     (OLD.status='created' AND NEW.status IN ('uploaded','rejected','expired')) OR
     (OLD.status='uploaded' AND NEW.status IN ('quarantined','rejected','expired')) OR
     (OLD.status='quarantined' AND NEW.status IN ('verified','rejected','expired'))
   ) THEN RAISE EXCEPTION 'BTP_MEDIA_UPLOAD_TRANSITION_INVALID'; END IF;

   IF OLD.status IN ('verified','rejected','expired') AND (
     NEW.status<>OLD.status OR
     NEW.actual_mime_type IS DISTINCT FROM OLD.actual_mime_type OR
     NEW.actual_byte_size IS DISTINCT FROM OLD.actual_byte_size OR
     NEW.sha256 IS DISTINCT FROM OLD.sha256 OR
     NEW.verified_at IS DISTINCT FROM OLD.verified_at OR
     NEW.uploaded_at IS DISTINCT FROM OLD.uploaded_at OR
     NEW.rejection_code IS DISTINCT FROM OLD.rejection_code OR
     NEW.scan_attempts IS DISTINCT FROM OLD.scan_attempts OR
     NEW.scan_lease_token_hash IS DISTINCT FROM OLD.scan_lease_token_hash OR
     NEW.scan_lease_expires_at IS DISTINCT FROM OLD.scan_lease_expires_at OR
     NEW.scan_started_at IS DISTINCT FROM OLD.scan_started_at OR
     NEW.scanner_engine IS DISTINCT FROM OLD.scanner_engine OR
     NEW.scanner_verdict IS DISTINCT FROM OLD.scanner_verdict OR
     NEW.scanner_completed_at IS DISTINCT FROM OLD.scanner_completed_at OR
     NEW.scanner_signature IS DISTINCT FROM OLD.scanner_signature
   ) THEN
     RAISE EXCEPTION 'BTP_MEDIA_UPLOAD_TERMINAL_STATE';
   END IF;
 END IF;
 NEW.updated_at=now();
 RETURN NEW;
END;
$$;
