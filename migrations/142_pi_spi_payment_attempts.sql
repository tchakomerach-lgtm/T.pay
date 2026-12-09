-- 142: durable PI-SPI provider attempts.
-- Provider state is evidence only; it never posts to the Financial Core ledger.
CREATE TABLE IF NOT EXISTS pi_spi_payment_attempts (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  payment_intent_id uuid NOT NULL REFERENCES payment_intents(id),
  participant_id text NOT NULL CHECK (length(participant_id) BETWEEN 2 AND 120),
  provider text NOT NULL DEFAULT 'PI-SPI' CHECK (provider = 'PI-SPI'),
  transaction_id text NOT NULL CHECK (length(transaction_id) BETWEEN 1 AND 200),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  amount_minor numeric(38,0) NOT NULL CHECK (amount_minor > 0),
  currency char(3) NOT NULL CHECK (currency = 'XOF'),
  status text NOT NULL CHECK (status IN (
    'created','submitted','pending','provider_confirmed','rejected','unknown','reconciliation_required'
  )),
  provider_reference text,
  end_to_end_id text,
  provider_status text,
  last_provider_observed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, idempotency_key),
  UNIQUE (organization_id, participant_id, transaction_id),
  UNIQUE (organization_id, id)
);

CREATE INDEX IF NOT EXISTS pi_spi_attempts_org_status_idx
  ON pi_spi_payment_attempts (organization_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS pi_spi_attempts_payment_intent_idx
  ON pi_spi_payment_attempts (organization_id, payment_intent_id, created_at DESC);

ALTER TABLE pi_spi_payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE pi_spi_payment_attempts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pi_spi_payment_attempts_org_access ON pi_spi_payment_attempts;
CREATE POLICY pi_spi_payment_attempts_org_access
  ON pi_spi_payment_attempts
  AS PERMISSIVE
  FOR ALL
  USING (organization_id = public.tpay_current_organization_id())
  WITH CHECK (organization_id = public.tpay_current_organization_id());

DROP POLICY IF EXISTS pi_spi_payment_attempts_tenant_fence ON pi_spi_payment_attempts;
CREATE POLICY pi_spi_payment_attempts_tenant_fence
  ON pi_spi_payment_attempts
  AS RESTRICTIVE
  FOR ALL
  USING (organization_id = public.tpay_current_organization_id())
  WITH CHECK (organization_id = public.tpay_current_organization_id());

COMMENT ON TABLE pi_spi_payment_attempts IS
  'PI-SPI outbound provider evidence. Provider confirmation is not ledger settlement; only Financial Core may post the ledger.';
