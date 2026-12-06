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
    (scan_lease_token_hash IS NOT NULL AND scan_lease_token_hash ~ '^[a-f0-9]{64}$'
      AND scan_lease_expires_at IS NOT NULL)
  );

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
