-- Bind every newly paid beneficiary slot to durable Financial Core evidence.
-- NOT VALID preserves historical paid rows while enforcing the invariant on new writes.
ALTER TABLE tontine_beneficiary_slots
  ADD COLUMN IF NOT EXISTS ledger_transaction_id text,
  ADD COLUMN IF NOT EXISTS settlement_reference text,
  ADD COLUMN IF NOT EXISTS payout_idempotency_key text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tontine_paid_slot_requires_financial_evidence'
      AND conrelid = 'tontine_beneficiary_slots'::regclass
  ) THEN
    ALTER TABLE tontine_beneficiary_slots
      ADD CONSTRAINT tontine_paid_slot_requires_financial_evidence
      CHECK (
        status <> 'paid'
        OR (
          ledger_transaction_id IS NOT NULL AND length(btrim(ledger_transaction_id)) > 0
          AND settlement_reference IS NOT NULL AND length(btrim(settlement_reference)) > 0
          AND payout_idempotency_key IS NOT NULL AND length(payout_idempotency_key) >= 12
        )
      ) NOT VALID;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_tontine_payout_idempotency_per_org
  ON tontine_beneficiary_slots (organization_id, payout_idempotency_key)
  WHERE payout_idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_tontine_payout_ledger_transaction
  ON tontine_beneficiary_slots (ledger_transaction_id)
  WHERE ledger_transaction_id IS NOT NULL;
