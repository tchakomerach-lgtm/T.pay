-- 144: durable PI-SPI webhook inbox with tenant-scoped processing leases.
-- Inbox rows are provider evidence only; they never post to the Financial Core ledger.
CREATE TABLE IF NOT EXISTS pi_spi_webhook_inbox (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  participant_id text NOT NULL CHECK (length(participant_id) BETWEEN 2 AND 120),
  event_id text NOT NULL CHECK (length(event_id) BETWEEN 1 AND 200),
  transaction_id text NOT NULL CHECK (length(transaction_id) BETWEEN 1 AND 200),
  payload_sha256 char(64) NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  raw_payload bytea NOT NULL CHECK (octet_length(raw_payload) BETWEEN 1 AND 1048576),
  signature_header text NOT NULL CHECK (length(signature_header) BETWEEN 1 AND 512),
  certificate_fingerprint_sha256 char(64) NOT NULL CHECK (certificate_fingerprint_sha256 ~ '^[A-Fa-f0-9]{64}$'),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','processing','processed','dead_letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  received_at timestamptz NOT NULL,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_owner text,
  lease_until timestamptz,
  processed_at timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, participant_id, event_id),
  CHECK ((state = 'processing') = (lease_owner IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK (state <> 'processed' OR processed_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS pi_spi_webhook_inbox_ready_idx
  ON pi_spi_webhook_inbox (organization_id, next_attempt_at, received_at)
  WHERE state IN ('pending','processing');
CREATE INDEX IF NOT EXISTS pi_spi_webhook_inbox_transaction_idx
  ON pi_spi_webhook_inbox (organization_id, participant_id, transaction_id, received_at DESC);
ALTER TABLE pi_spi_webhook_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE pi_spi_webhook_inbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pi_spi_webhook_inbox_org_access ON pi_spi_webhook_inbox;
CREATE POLICY pi_spi_webhook_inbox_org_access
  ON pi_spi_webhook_inbox AS PERMISSIVE FOR ALL
  USING (organization_id = public.tpay_current_organization_id())
  WITH CHECK (organization_id = public.tpay_current_organization_id());
DROP POLICY IF EXISTS pi_spi_webhook_inbox_tenant_fence ON pi_spi_webhook_inbox;
CREATE POLICY pi_spi_webhook_inbox_tenant_fence
  ON pi_spi_webhook_inbox AS RESTRICTIVE FOR ALL
  USING (organization_id = public.tpay_current_organization_id())
  WITH CHECK (organization_id = public.tpay_current_organization_id());
COMMENT ON TABLE pi_spi_webhook_inbox IS
  'Durable, tenant-isolated PI-SPI webhook ingress. Raw signed bytes and mTLS peer fingerprint are retained for audit; no direct ledger effects.';
