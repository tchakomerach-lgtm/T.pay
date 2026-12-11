-- Microfinance trusted-device lifecycle and append-only audit.
-- Enrollment/revocation is operational security metadata; it never grants finance or ledger permissions.
ALTER TABLE customer_field_agent_bindings
  ADD COLUMN IF NOT EXISTS device_key_thumbprint char(64),
  ADD COLUMN IF NOT EXISTS approved_by uuid,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_seen_sequence bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS revoked_by uuid,
  ADD COLUMN IF NOT EXISTS revocation_reason text,
  ADD COLUMN IF NOT EXISTS binding_version integer NOT NULL DEFAULT 1;

DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_field_binding_thumbprint_check' AND conrelid = 'customer_field_agent_bindings'::regclass) THEN
    ALTER TABLE customer_field_agent_bindings ADD CONSTRAINT customer_field_binding_thumbprint_check
      CHECK (device_key_thumbprint IS NULL OR device_key_thumbprint ~ '^[0-9a-f]{64}$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_field_binding_sequence_check' AND conrelid = 'customer_field_agent_bindings'::regclass) THEN
    ALTER TABLE customer_field_agent_bindings ADD CONSTRAINT customer_field_binding_sequence_check CHECK (last_seen_sequence >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_field_binding_version_check' AND conrelid = 'customer_field_agent_bindings'::regclass) THEN
    ALTER TABLE customer_field_agent_bindings ADD CONSTRAINT customer_field_binding_version_check CHECK (binding_version > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_field_binding_revocation_pair_check' AND conrelid = 'customer_field_agent_bindings'::regclass) THEN
    ALTER TABLE customer_field_agent_bindings ADD CONSTRAINT customer_field_binding_revocation_pair_check
      CHECK ((revoked_at IS NULL AND revoked_by IS NULL AND revocation_reason IS NULL) OR
             (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND length(trim(revocation_reason)) >= 8));
  END IF;
END
$migration$;

CREATE TABLE IF NOT EXISTS customer_field_device_audit (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  actor_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  device_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('enrollment_requested','enrollment_approved','enrollment_rejected','device_revoked','heartbeat_accepted','sequence_rejected')),
  event_at timestamptz NOT NULL DEFAULT now(),
  correlation_id uuid NOT NULL,
  binding_version integer NOT NULL CHECK (binding_version > 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  previous_event_hash char(64),
  event_hash char(64) NOT NULL CHECK (event_hash ~ '^[0-9a-f]{64}$'),
  UNIQUE (organization_id, event_hash)
);

CREATE INDEX IF NOT EXISTS idx_customer_field_device_audit_timeline
  ON customer_field_device_audit (organization_id, device_id, event_at DESC);

ALTER TABLE customer_field_device_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_field_device_audit FORCE ROW LEVEL SECURITY;
DO $policy$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname=current_schema() AND tablename='customer_field_device_audit' AND policyname='customer_field_device_audit_tenant_scope') THEN
    CREATE POLICY customer_field_device_audit_tenant_scope ON customer_field_device_audit
      USING (organization_id = nullif(current_setting('tpay.organization_id', true), '')::uuid)
      WITH CHECK (organization_id = nullif(current_setting('tpay.organization_id', true), '')::uuid);
  END IF;
END
$policy$;

CREATE OR REPLACE FUNCTION prevent_customer_field_device_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  RAISE EXCEPTION 'FIELD_DEVICE_AUDIT_APPEND_ONLY' USING ERRCODE = '55000';
END
$function$;

DROP TRIGGER IF EXISTS customer_field_device_audit_immutable ON customer_field_device_audit;
CREATE TRIGGER customer_field_device_audit_immutable
  BEFORE UPDATE OR DELETE ON customer_field_device_audit
  FOR EACH ROW EXECUTE FUNCTION prevent_customer_field_device_audit_mutation();
