-- BTP-020: invoice numbering and database-enforced commercial document lifecycle.
CREATE TABLE IF NOT EXISTS construction_invoice_sequences (
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  invoice_year integer NOT NULL CHECK (invoice_year BETWEEN 2020 AND 2200),
  next_value bigint NOT NULL CHECK (next_value > 0),
  PRIMARY KEY (tenant_id,organization_id,invoice_year),
  FOREIGN KEY (tenant_id,organization_id)
    REFERENCES tpay_organization_tenants(tenant_id,organization_id) ON DELETE RESTRICT
);
ALTER TABLE construction_invoice_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE construction_invoice_sequences FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS construction_invoice_sequences_organization_access ON construction_invoice_sequences;
CREATE POLICY construction_invoice_sequences_organization_access
  ON construction_invoice_sequences AS PERMISSIVE FOR ALL
  USING (tenant_id=current_setting('tpay.tenant_id',true) AND organization_id=public.tpay_current_organization_id())
  WITH CHECK (tenant_id=current_setting('tpay.tenant_id',true) AND organization_id=public.tpay_current_organization_id());
DROP POLICY IF EXISTS construction_invoice_sequences_tenant_fence ON construction_invoice_sequences;
CREATE POLICY construction_invoice_sequences_tenant_fence
  ON construction_invoice_sequences AS RESTRICTIVE FOR ALL
  USING (tenant_id=current_setting('tpay.tenant_id',true) AND organization_id=public.tpay_current_organization_id())
  WITH CHECK (tenant_id=current_setting('tpay.tenant_id',true) AND organization_id=public.tpay_current_organization_id());

ALTER TABLE construction_invoice_payment_allocations
  ADD COLUMN IF NOT EXISTS ledger_transaction_id uuid;
DO $fk$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname='construction_invoice_allocation_ledger_fk'
      AND conrelid='construction_invoice_payment_allocations'::regclass
  ) THEN
    ALTER TABLE construction_invoice_payment_allocations
      ADD CONSTRAINT construction_invoice_allocation_ledger_fk
      FOREIGN KEY (organization_id,ledger_transaction_id)
      REFERENCES ledger_transactions(organization_id,id) ON DELETE RESTRICT;
  END IF;
END $fk$;

CREATE OR REPLACE FUNCTION construction_invoice_items_draft_only()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_status text; new_status text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT status INTO old_status FROM construction_invoices
     WHERE tenant_id=OLD.tenant_id AND organization_id=OLD.organization_id AND id=OLD.invoice_id FOR UPDATE;
    IF old_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'CONSTRUCTION_INVOICE_ITEMS_LOCKED' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT status INTO new_status FROM construction_invoices
     WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id AND id=NEW.invoice_id FOR UPDATE;
    IF new_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'CONSTRUCTION_INVOICE_ITEMS_LOCKED' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='UPDATE' AND (NEW.tenant_id,NEW.organization_id,NEW.invoice_id) IS DISTINCT FROM (OLD.tenant_id,OLD.organization_id,OLD.invoice_id) THEN
    RAISE EXCEPTION 'CONSTRUCTION_INVOICE_ITEM_MOVE_FORBIDDEN' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION construction_invoice_lifecycle_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE settlement_context text := current_setting('tpay.invoice_settlement_context',true);
DECLARE void_context text := current_setting('tpay.invoice_void_context',true);
DECLARE overdue_context text := current_setting('tpay.invoice_overdue_context',true);
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'CONSTRUCTION_INVOICE_DELETE_FORBIDDEN' USING ERRCODE='23514';
  END IF;
  IF (NEW.id,NEW.tenant_id,NEW.organization_id,NEW.project_id,NEW.invoice_number,NEW.client_subject_id,NEW.currency,NEW.created_by,NEW.created_at)
     IS DISTINCT FROM
     (OLD.id,OLD.tenant_id,OLD.organization_id,OLD.project_id,OLD.invoice_number,OLD.client_subject_id,OLD.currency,OLD.created_by,OLD.created_at) THEN
    RAISE EXCEPTION 'CONSTRUCTION_INVOICE_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF OLD.status='draft' THEN
    IF NEW.paid_minor<>0 THEN
      RAISE EXCEPTION 'CONSTRUCTION_DRAFT_INVOICE_CANNOT_BE_PAID' USING ERRCODE='23514';
    END IF;
    IF NEW.status NOT IN ('draft','issued','void') THEN
      RAISE EXCEPTION 'CONSTRUCTION_INVOICE_TRANSITION_INVALID' USING ERRCODE='23514';
    END IF;
    IF NEW.status='void' AND (void_context IS DISTINCT FROM 'server_void' OR NEW.voided_at IS NULL OR NEW.voided_by IS NULL OR length(btrim(coalesce(NEW.void_reason,'')))=0) THEN
      RAISE EXCEPTION 'CONSTRUCTION_INVOICE_VOID_CONTEXT_REQUIRED' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF settlement_context='financial_core_settlement'
     AND NEW.status IN ('issued','partially_paid','paid','overdue')
     AND NEW.total_minor=OLD.total_minor AND NEW.subtotal_minor=OLD.subtotal_minor
     AND NEW.tax_minor=OLD.tax_minor AND NEW.client_snapshot=OLD.client_snapshot
     AND NEW.issue_date=OLD.issue_date AND NEW.due_date=OLD.due_date
     AND NEW.issued_at=OLD.issued_at AND NEW.issued_by=OLD.issued_by
     AND NEW.paid_minor BETWEEN 0 AND NEW.total_minor THEN
    RETURN NEW;
  END IF;
  IF void_context='server_void' AND NEW.status='void'
     AND OLD.status IN ('issued','partially_paid','overdue')
     AND NEW.voided_at IS NOT NULL AND NEW.voided_by IS NOT NULL
     AND length(btrim(coalesce(NEW.void_reason,'')))>0
     AND NEW.total_minor=OLD.total_minor AND NEW.paid_minor=OLD.paid_minor THEN
    RETURN NEW;
  END IF;
  IF overdue_context='server_overdue' AND NEW.status='overdue'
     AND OLD.status IN ('issued','partially_paid') AND NEW.paid_minor=OLD.paid_minor
     AND NEW.total_minor=OLD.total_minor THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'CONSTRUCTION_INVOICE_ISSUED_IMMUTABLE' USING ERRCODE='23514';
END $$;
DROP TRIGGER IF EXISTS construction_invoice_lifecycle_guard_trigger ON construction_invoices;
CREATE TRIGGER construction_invoice_lifecycle_guard_trigger
  BEFORE UPDATE OR DELETE ON construction_invoices
  FOR EACH ROW EXECUTE FUNCTION construction_invoice_lifecycle_guard();

CREATE OR REPLACE FUNCTION construction_invoice_allocation_settlement_guard()
RETURNS trigger LANGUAGE plpgsql AS $alloc$
DECLARE intent_state text; intent_amount numeric; intent_currency text;
BEGIN
  IF TG_OP='DELETE' OR current_setting('tpay.invoice_settlement_context',true) IS DISTINCT FROM 'financial_core_settlement' THEN
    RAISE EXCEPTION 'CONSTRUCTION_INVOICE_ALLOCATION_FINANCIAL_CORE_ONLY' USING ERRCODE='23514';
  END IF;
  IF (NEW.id,NEW.tenant_id,NEW.organization_id,NEW.invoice_id,NEW.payment_intent_id,NEW.idempotency_key,NEW.amount_minor,NEW.currency,NEW.provider_code,NEW.created_at)
     IS DISTINCT FROM
     (OLD.id,OLD.tenant_id,OLD.organization_id,OLD.invoice_id,OLD.payment_intent_id,OLD.idempotency_key,OLD.amount_minor,OLD.currency,OLD.provider_code,OLD.created_at) THEN
    RAISE EXCEPTION 'CONSTRUCTION_INVOICE_ALLOCATION_IMMUTABLE_FIELDS' USING ERRCODE='23514';
  END IF;
  IF NOT ((OLD.status='pending' AND NEW.status IN ('settled','failed'))
       OR (OLD.status='settled' AND NEW.status='reversed')
       OR (OLD.status=NEW.status)) THEN
    RAISE EXCEPTION 'CONSTRUCTION_INVOICE_ALLOCATION_TRANSITION_INVALID' USING ERRCODE='23514';
  END IF;
  IF NEW.status='settled' THEN
    SELECT state,amount_minor,currency INTO intent_state,intent_amount,intent_currency
      FROM payment_intents WHERE organization_id=NEW.organization_id AND id=NEW.payment_intent_id;
    IF NEW.settled_at IS NULL OR NEW.ledger_transaction_id IS NULL
       OR length(btrim(coalesce(NEW.provider_reference,'')))<3
       OR intent_state IS DISTINCT FROM 'settled'
       OR intent_amount IS DISTINCT FROM NEW.amount_minor
       OR intent_currency IS DISTINCT FROM NEW.currency THEN
      RAISE EXCEPTION 'CONSTRUCTION_INVOICE_ALLOCATION_SETTLEMENT_EVIDENCE_REQUIRED' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $alloc$;
DROP TRIGGER IF EXISTS construction_invoice_allocation_settlement_guard_trigger ON construction_invoice_payment_allocations;
CREATE TRIGGER construction_invoice_allocation_settlement_guard_trigger
  BEFORE UPDATE OR DELETE ON construction_invoice_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION construction_invoice_allocation_settlement_guard();

CREATE OR REPLACE FUNCTION construction_payment_receipt_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'CONSTRUCTION_PAYMENT_RECEIPT_IMMUTABLE' USING ERRCODE='23514';
END $$;
DROP TRIGGER IF EXISTS construction_payment_receipt_immutable_trigger ON construction_payment_receipts;
CREATE TRIGGER construction_payment_receipt_immutable_trigger
  BEFORE UPDATE OR DELETE ON construction_payment_receipts
  FOR EACH ROW EXECUTE FUNCTION construction_payment_receipt_immutable();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname='construction_receipt_ledger_transaction_fk'
      AND conrelid='construction_payment_receipts'::regclass
  ) THEN
    ALTER TABLE construction_payment_receipts
      ADD CONSTRAINT construction_receipt_ledger_transaction_fk
      FOREIGN KEY (organization_id,ledger_transaction_id)
      REFERENCES ledger_transactions(organization_id,id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION construction_receipt_requires_settled_allocation()
RETURNS trigger LANGUAGE plpgsql AS $receipt$
DECLARE allocation_status text; allocation_amount bigint; allocation_invoice uuid; allocation_ledger_id uuid; allocation_provider_reference text;
DECLARE intent_state text; intent_amount numeric; intent_currency text;
DECLARE ledger_debit numeric; ledger_credit numeric; ledger_currency_count integer; ledger_currency text;
BEGIN
  SELECT a.status,a.amount_minor,a.invoice_id,a.ledger_transaction_id,a.provider_reference,
         p.state,p.amount_minor,p.currency
    INTO allocation_status,allocation_amount,allocation_invoice,allocation_ledger_id,allocation_provider_reference,
         intent_state,intent_amount,intent_currency
    FROM construction_invoice_payment_allocations a
    JOIN payment_intents p ON p.organization_id=a.organization_id AND p.id=a.payment_intent_id
   WHERE a.tenant_id=NEW.tenant_id AND a.organization_id=NEW.organization_id AND a.id=NEW.allocation_id;
  IF allocation_status IS DISTINCT FROM 'settled'
     OR allocation_amount IS DISTINCT FROM NEW.amount_minor
     OR allocation_invoice IS DISTINCT FROM NEW.invoice_id
     OR allocation_ledger_id IS DISTINCT FROM NEW.ledger_transaction_id
     OR allocation_ledger_id IS NULL
     OR allocation_provider_reference IS DISTINCT FROM NEW.provider_reference
     OR intent_state IS DISTINCT FROM 'settled'
     OR intent_amount IS DISTINCT FROM NEW.amount_minor
     OR intent_currency IS DISTINCT FROM NEW.currency THEN
    RAISE EXCEPTION 'CONSTRUCTION_RECEIPT_REQUIRES_MATCHED_SETTLEMENT_EVIDENCE' USING ERRCODE='23514';
  END IF;
  SELECT COALESCE(SUM(amount_minor) FILTER (WHERE direction='debit'),0),
         COALESCE(SUM(amount_minor) FILTER (WHERE direction='credit'),0),
         COUNT(DISTINCT currency)::integer,MIN(currency)
    INTO ledger_debit,ledger_credit,ledger_currency_count,ledger_currency
    FROM ledger_lines
   WHERE organization_id=NEW.organization_id AND transaction_id=NEW.ledger_transaction_id;
  IF ledger_debit IS DISTINCT FROM NEW.amount_minor::numeric
     OR ledger_credit IS DISTINCT FROM NEW.amount_minor::numeric
     OR ledger_currency_count<>1 OR ledger_currency IS DISTINCT FROM NEW.currency THEN
    RAISE EXCEPTION 'CONSTRUCTION_RECEIPT_LEDGER_AMOUNT_OR_CURRENCY_MISMATCH' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $receipt$;
DROP TRIGGER IF EXISTS construction_receipt_settlement_guard ON construction_payment_receipts;
CREATE TRIGGER construction_receipt_settlement_guard
  BEFORE INSERT ON construction_payment_receipts
  FOR EACH ROW EXECUTE FUNCTION construction_receipt_requires_settled_allocation();

COMMENT ON TABLE construction_invoice_sequences IS 'Atomic tenant/organization/year invoice numbering; gaps are permitted after transaction rollback.';
COMMENT ON FUNCTION construction_invoice_lifecycle_guard() IS 'Issued invoices are immutable except through explicit settlement, overdue or void contexts.';
