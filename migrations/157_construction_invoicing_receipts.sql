-- BTP-019: construction commercial documents and Financial Core settlement evidence.
-- This migration stores invoice snapshots and receipt evidence. It never posts Ledger entries.
CREATE TABLE IF NOT EXISTS construction_invoices (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  invoice_number text NOT NULL CHECK (length(btrim(invoice_number)) BETWEEN 3 AND 80),
  client_subject_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','partially_paid','paid','overdue','void')),
  currency char(3) NOT NULL DEFAULT 'XOF' CHECK (currency = 'XOF'),
  subtotal_minor bigint NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  total_minor bigint NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  paid_minor bigint NOT NULL DEFAULT 0 CHECK (paid_minor >= 0 AND paid_minor <= total_minor),
  issue_date date,
  due_date date,
  issued_at timestamptz,
  issued_by uuid,
  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  client_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(client_snapshot)='object'),
  terms text,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, project_id)
    REFERENCES construction_projects(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, invoice_number),
  CHECK (due_date IS NULL OR issue_date IS NULL OR due_date >= issue_date),
  CHECK ((status='draft' AND issued_at IS NULL AND issued_by IS NULL)
      OR (status<>'draft' AND status<>'void' AND issued_at IS NOT NULL AND issued_by IS NOT NULL)
      OR (status='void' AND issued_at IS NOT NULL AND issued_by IS NOT NULL AND voided_at IS NOT NULL AND voided_by IS NOT NULL AND length(btrim(coalesce(void_reason,'')))>0))
);
CREATE INDEX IF NOT EXISTS idx_construction_invoices_project_status
  ON construction_invoices(tenant_id,organization_id,project_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_construction_invoices_client_due
  ON construction_invoices(tenant_id,organization_id,client_subject_id,due_date)
  WHERE status IN ('issued','partially_paid','overdue');

CREATE TABLE IF NOT EXISTS construction_invoice_items (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 500),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 1000),
  quantity_milli bigint NOT NULL CHECK (quantity_milli > 0),
  unit_code text NOT NULL CHECK (unit_code ~ '^[A-Z0-9]{1,12}$'),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  tax_rate_bps integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  line_subtotal_minor bigint NOT NULL CHECK (line_subtotal_minor >= 0),
  line_tax_minor bigint NOT NULL CHECK (line_tax_minor >= 0),
  line_total_minor bigint NOT NULL CHECK (line_total_minor = line_subtotal_minor + line_tax_minor),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,organization_id,invoice_id)
    REFERENCES construction_invoices(tenant_id,organization_id,id) ON DELETE RESTRICT,
  UNIQUE (tenant_id,organization_id,id),
  UNIQUE (tenant_id,organization_id,invoice_id,position)
);
CREATE INDEX IF NOT EXISTS idx_construction_invoice_items_invoice
  ON construction_invoice_items(tenant_id,organization_id,invoice_id,position);

CREATE TABLE IF NOT EXISTS construction_invoice_events (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('created','item_added','issued','payment_pending','payment_settled','payment_reversed','overdue','voided')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload)='object'),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,organization_id,invoice_id)
    REFERENCES construction_invoices(tenant_id,organization_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_construction_invoice_events_invoice
  ON construction_invoice_events(tenant_id,organization_id,invoice_id,occurred_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_intents_organization_id_id
  ON payment_intents(organization_id,id);

CREATE TABLE IF NOT EXISTS construction_invoice_payment_allocations (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  payment_intent_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 12 AND 200),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency char(3) NOT NULL DEFAULT 'XOF' CHECK (currency='XOF'),
  provider_code text NOT NULL DEFAULT 'tpay_profile' CHECK (provider_code='tpay_profile'),
  provider_reference text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','settled','failed','reversed')),
  settled_at timestamptz,
  reversed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,organization_id,invoice_id)
    REFERENCES construction_invoices(tenant_id,organization_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id,payment_intent_id) REFERENCES payment_intents(organization_id,id) ON DELETE RESTRICT,
  UNIQUE (tenant_id,organization_id,id),
  UNIQUE (tenant_id,organization_id,idempotency_key),
  UNIQUE (tenant_id,organization_id,payment_intent_id),
  CHECK ((status='settled' AND settled_at IS NOT NULL) OR (status<>'settled' AND settled_at IS NULL)),
  CHECK ((status='reversed' AND reversed_at IS NOT NULL) OR (status<>'reversed' AND reversed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_construction_invoice_allocations_invoice
  ON construction_invoice_payment_allocations(tenant_id,organization_id,invoice_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS construction_payment_receipts (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  allocation_id uuid NOT NULL,
  receipt_number text NOT NULL CHECK (length(btrim(receipt_number)) BETWEEN 3 AND 80),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency char(3) NOT NULL DEFAULT 'XOF' CHECK (currency='XOF'),
  provider_code text NOT NULL DEFAULT 'tpay_profile' CHECK (provider_code='tpay_profile'),
  provider_reference text NOT NULL CHECK (length(btrim(provider_reference)) BETWEEN 3 AND 200),
  ledger_transaction_id uuid NOT NULL,
  receipt_sha256 char(64) NOT NULL CHECK (receipt_sha256 ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,organization_id,invoice_id)
    REFERENCES construction_invoices(tenant_id,organization_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,organization_id,allocation_id)
    REFERENCES construction_invoice_payment_allocations(tenant_id,organization_id,id) ON DELETE RESTRICT,
  UNIQUE (tenant_id,organization_id,id),
  UNIQUE (tenant_id,organization_id,receipt_number),
  UNIQUE (tenant_id,organization_id,allocation_id)
);
CREATE INDEX IF NOT EXISTS idx_construction_receipts_invoice
  ON construction_payment_receipts(tenant_id,organization_id,invoice_id,issued_at DESC);

CREATE OR REPLACE FUNCTION construction_invoice_items_draft_only()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_status text;
BEGIN
  SELECT status INTO current_status FROM construction_invoices
   WHERE tenant_id=COALESCE(NEW.tenant_id,OLD.tenant_id)
     AND organization_id=COALESCE(NEW.organization_id,OLD.organization_id)
     AND id=COALESCE(NEW.invoice_id,OLD.invoice_id)
   FOR UPDATE;
  IF current_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'CONSTRUCTION_INVOICE_ITEMS_LOCKED' USING ERRCODE='23514';
  END IF;
  RETURN COALESCE(NEW,OLD);
END $$;
DROP TRIGGER IF EXISTS construction_invoice_items_draft_guard ON construction_invoice_items;
CREATE TRIGGER construction_invoice_items_draft_guard
  BEFORE INSERT OR UPDATE OR DELETE ON construction_invoice_items
  FOR EACH ROW EXECUTE FUNCTION construction_invoice_items_draft_only();

CREATE OR REPLACE FUNCTION construction_invoice_event_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'CONSTRUCTION_INVOICE_EVENT_IMMUTABLE' USING ERRCODE='23514';
END $$;
DROP TRIGGER IF EXISTS construction_invoice_events_no_mutation ON construction_invoice_events;
CREATE TRIGGER construction_invoice_events_no_mutation
  BEFORE UPDATE OR DELETE ON construction_invoice_events
  FOR EACH ROW EXECUTE FUNCTION construction_invoice_event_immutable();

CREATE OR REPLACE FUNCTION construction_receipt_requires_settled_allocation()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allocation_status text; allocation_amount bigint; allocation_invoice uuid;
BEGIN
  SELECT status,amount_minor,invoice_id INTO allocation_status,allocation_amount,allocation_invoice
    FROM construction_invoice_payment_allocations
   WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id AND id=NEW.allocation_id;
  IF allocation_status IS DISTINCT FROM 'settled'
     OR allocation_amount IS DISTINCT FROM NEW.amount_minor
     OR allocation_invoice IS DISTINCT FROM NEW.invoice_id THEN
    RAISE EXCEPTION 'CONSTRUCTION_RECEIPT_REQUIRES_SETTLED_ALLOCATION' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS construction_receipt_settlement_guard ON construction_payment_receipts;
CREATE TRIGGER construction_receipt_settlement_guard
  BEFORE INSERT ON construction_payment_receipts
  FOR EACH ROW EXECUTE FUNCTION construction_receipt_requires_settled_allocation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['construction_invoices','construction_invoice_items','construction_invoice_events',
    'construction_invoice_payment_allocations','construction_payment_receipts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I',t||'_organization_access',t);
    EXECUTE format('CREATE POLICY %I ON %I AS PERMISSIVE FOR ALL USING (tenant_id=current_setting(''tpay.tenant_id'',true) AND organization_id=public.tpay_current_organization_id()) WITH CHECK (tenant_id=current_setting(''tpay.tenant_id'',true) AND organization_id=public.tpay_current_organization_id())',t||'_organization_access',t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I',t||'_tenant_fence',t);
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL USING (tenant_id=current_setting(''tpay.tenant_id'',true) AND organization_id=public.tpay_current_organization_id()) WITH CHECK (tenant_id=current_setting(''tpay.tenant_id'',true) AND organization_id=public.tpay_current_organization_id())',t||'_tenant_fence',t);
  END LOOP;
END $$;

COMMENT ON TABLE construction_invoices IS 'BTP commercial invoice snapshot; issuance locks line items; never mutates Financial Core Ledger.';
COMMENT ON TABLE construction_payment_receipts IS 'Immutable proof of a settled T.Pay Profile payment allocation; cannot be created from client-submitted evidence.';
