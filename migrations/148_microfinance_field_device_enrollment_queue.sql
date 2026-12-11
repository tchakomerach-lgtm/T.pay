-- Pending enrollment requests are separate from trusted bindings. A request never grants field access.
CREATE TABLE IF NOT EXISTS customer_field_device_enrollment_requests (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  actor_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  device_id uuid NOT NULL,
  device_key_thumbprint char(64) NOT NULL CHECK (device_key_thumbprint ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN ('pending','approved','rejected','expired','cancelled')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text,
  binding_id uuid,
  correlation_id uuid NOT NULL,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, device_id) REFERENCES api_devices (organization_id, id),
  CHECK (expires_at > requested_at),
  CHECK ((status='pending' AND decided_by IS NULL AND decided_at IS NULL)
      OR (status<>'pending' AND decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
COMMENT ON COLUMN customer_field_device_enrollment_requests.device_key_thumbprint IS 'Client-reported key thumbprint; not cryptographic device attestation.';
CREATE UNIQUE INDEX IF NOT EXISTS ux_customer_field_enrollment_one_pending_device
  ON customer_field_device_enrollment_requests (organization_id, device_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS idx_customer_field_enrollment_queue
  ON customer_field_device_enrollment_requests (organization_id, status, requested_at);

ALTER TABLE customer_field_device_enrollment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_field_device_enrollment_requests FORCE ROW LEVEL SECURITY;
DO $policy$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname=current_schema() AND tablename='customer_field_device_enrollment_requests' AND policyname='customer_field_device_enrollment_tenant_scope') THEN
  CREATE POLICY customer_field_device_enrollment_tenant_scope ON customer_field_device_enrollment_requests
   USING (organization_id=nullif(current_setting('tpay.organization_id',true),'')::uuid)
   WITH CHECK (organization_id=nullif(current_setting('tpay.organization_id',true),'')::uuid);
 END IF;
END
$policy$;
