-- BTP-007: procurement, site inventory and equipment lifecycle persistence.
-- This migration establishes tenant/org-safe domain records only. It does not
-- create payable balances or post to the Financial Core ledger.

CREATE TABLE IF NOT EXISTS construction_suppliers (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  supplier_code text NOT NULL CHECK (length(btrim(supplier_code)) BETWEEN 1 AND 64),
  legal_name text NOT NULL CHECK (length(btrim(legal_name)) BETWEEN 1 AND 240),
  display_name text,
  tax_identifier text,
  email text,
  phone text,
  address text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','suspended','archived')),
  qualification_notes text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id)
    REFERENCES tpay_organization_tenants(tenant_id, organization_id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, supplier_code)
);
CREATE INDEX IF NOT EXISTS idx_construction_suppliers_scope_status
  ON construction_suppliers(tenant_id, organization_id, status, legal_name);

CREATE TABLE IF NOT EXISTS construction_materials (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  sku text NOT NULL CHECK (length(btrim(sku)) BETWEEN 1 AND 80),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
  description text,
  unit_code text NOT NULL CHECK (unit_code ~ '^[A-Z0-9]{1,12}$'),
  reorder_threshold numeric(18,3) NOT NULL DEFAULT 0 CHECK (reorder_threshold >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id)
    REFERENCES tpay_organization_tenants(tenant_id, organization_id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, sku)
);
CREATE INDEX IF NOT EXISTS idx_construction_materials_scope_active
  ON construction_materials(tenant_id, organization_id, is_active, name);

CREATE UNIQUE INDEX IF NOT EXISTS uq_construction_sites_scope_id
  ON construction_sites(tenant_id, organization_id, id);

CREATE TABLE IF NOT EXISTS construction_purchase_requests (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  site_id uuid,
  request_code text NOT NULL CHECK (length(btrim(request_code)) BETWEEN 1 AND 64),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','submitted','approved','rejected','ordered','cancelled')),
  needed_by date,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  requested_by uuid NOT NULL,
  submitted_at timestamptz,
  decided_at timestamptz,
  decision_actor_id uuid,
  payload_sha256 char(64),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, project_id)
    REFERENCES construction_projects(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, project_id, site_id)
    REFERENCES construction_sites(tenant_id, organization_id, project_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, request_code),
  CHECK ((status IN ('draft','cancelled') AND submitted_at IS NULL AND payload_sha256 IS NULL)
      OR (status IN ('submitted','approved','rejected','ordered') AND submitted_at IS NOT NULL AND payload_sha256 ~ '^[0-9a-f]{64}$')),
  CHECK ((status IN ('approved','rejected','ordered') AND decided_at IS NOT NULL AND decision_actor_id IS NOT NULL)
      OR (status IN ('draft','submitted','cancelled') AND decided_at IS NULL AND decision_actor_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_construction_purchase_requests_project
  ON construction_purchase_requests(tenant_id, organization_id, project_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS construction_purchase_request_items (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  request_id uuid NOT NULL,
  material_id uuid,
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 500),
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  unit_code text NOT NULL CHECK (unit_code ~ '^[A-Z0-9]{1,12}$'),
  estimated_unit_cost_minor bigint CHECK (estimated_unit_cost_minor IS NULL OR estimated_unit_cost_minor >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, request_id)
    REFERENCES construction_purchase_requests(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, material_id)
    REFERENCES construction_materials(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id)
);
CREATE INDEX IF NOT EXISTS idx_construction_purchase_request_items_request
  ON construction_purchase_request_items(tenant_id, organization_id, request_id);

CREATE TABLE IF NOT EXISTS construction_purchase_request_approvals (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  request_id uuid NOT NULL,
  approver_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved','rejected')),
  payload_sha256 char(64) NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  mfa_verified_at timestamptz NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, request_id)
    REFERENCES construction_purchase_requests(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, request_id)
);

CREATE TABLE IF NOT EXISTS construction_purchase_orders (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  site_id uuid,
  request_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  order_code text NOT NULL CHECK (length(btrim(order_code)) BETWEEN 1 AND 64),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','issued','partially_received','received','cancelled')),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  expected_delivery_date date,
  issued_at timestamptz,
  created_by uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, project_id)
    REFERENCES construction_projects(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, project_id, site_id)
    REFERENCES construction_sites(tenant_id, organization_id, project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, request_id)
    REFERENCES construction_purchase_requests(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, supplier_id)
    REFERENCES construction_suppliers(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, order_code)
);
CREATE INDEX IF NOT EXISTS idx_construction_purchase_orders_supplier
  ON construction_purchase_orders(tenant_id, organization_id, supplier_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS construction_purchase_order_items (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  request_item_id uuid NOT NULL,
  material_id uuid,
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 500),
  ordered_quantity numeric(18,3) NOT NULL CHECK (ordered_quantity > 0),
  unit_code text NOT NULL CHECK (unit_code ~ '^[A-Z0-9]{1,12}$'),
  unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, purchase_order_id)
    REFERENCES construction_purchase_orders(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, request_item_id)
    REFERENCES construction_purchase_request_items(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, material_id)
    REFERENCES construction_materials(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id)
);

CREATE TABLE IF NOT EXISTS construction_goods_receipts (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  receipt_code text NOT NULL CHECK (length(btrim(receipt_code)) BETWEEN 1 AND 64),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed','disputed','cancelled')),
  received_by uuid NOT NULL,
  received_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, purchase_order_id)
    REFERENCES construction_purchase_orders(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, receipt_code)
);

CREATE TABLE IF NOT EXISTS construction_goods_receipt_items (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  purchase_order_item_id uuid NOT NULL,
  accepted_quantity numeric(18,3) NOT NULL DEFAULT 0 CHECK (accepted_quantity >= 0),
  rejected_quantity numeric(18,3) NOT NULL DEFAULT 0 CHECK (rejected_quantity >= 0),
  rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, receipt_id)
    REFERENCES construction_goods_receipts(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, purchase_order_item_id)
    REFERENCES construction_purchase_order_items(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  CHECK (accepted_quantity + rejected_quantity > 0),
  CHECK (rejected_quantity = 0 OR length(btrim(coalesce(rejection_reason,''))) > 0)
);

CREATE TABLE IF NOT EXISTS construction_inventory_balances (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  material_id uuid NOT NULL,
  quantity numeric(18,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, site_id)
    REFERENCES construction_sites(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, material_id)
    REFERENCES construction_materials(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, site_id, material_id)
);

CREATE TABLE IF NOT EXISTS construction_inventory_movements (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  material_id uuid NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN ('receipt','issue','transfer_in','transfer_out','adjustment')),
  quantity_delta numeric(18,3) NOT NULL CHECK (quantity_delta <> 0),
  unit_code text NOT NULL CHECK (unit_code ~ '^[A-Z0-9]{1,12}$'),
  source_type text NOT NULL CHECK (source_type IN ('goods_receipt','site_transfer','inventory_count','manual_issue')),
  source_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 16 AND 200),
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, site_id)
    REFERENCES construction_sites(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, material_id)
    REFERENCES construction_materials(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_construction_inventory_movements_site_material
  ON construction_inventory_movements(tenant_id, organization_id, site_id, material_id, occurred_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_construction_inventory_receipt_material
  ON construction_inventory_movements(tenant_id, organization_id, source_id, material_id)
  WHERE source_type='goods_receipt';
ALTER TABLE construction_inventory_movements
  DROP CONSTRAINT IF EXISTS construction_inventory_movement_source_type_check;
ALTER TABLE construction_inventory_movements
  ADD CONSTRAINT construction_inventory_movement_source_type_check
  CHECK (
    (movement_type='receipt' AND source_type='goods_receipt') OR
    (movement_type='issue' AND source_type='manual_issue') OR
    (movement_type IN ('transfer_in','transfer_out') AND source_type='site_transfer') OR
    (movement_type='adjustment' AND source_type='inventory_count')
  );

CREATE TABLE IF NOT EXISTS construction_equipment_assets (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  asset_code text NOT NULL CHECK (length(btrim(asset_code)) BETWEEN 1 AND 64),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
  category text NOT NULL CHECK (length(btrim(category)) BETWEEN 1 AND 80),
  ownership text NOT NULL CHECK (ownership IN ('owned','leased','rented')),
  status text NOT NULL DEFAULT 'available'
    CHECK (status IN ('available','assigned','maintenance','out_of_service','retired')),
  serial_number text,
  meter_unit text CHECK (meter_unit IS NULL OR meter_unit IN ('hour','km','cycle')),
  meter_value numeric(18,2) CHECK (meter_value IS NULL OR meter_value >= 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id)
    REFERENCES tpay_organization_tenants(tenant_id, organization_id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, asset_code)
);
CREATE INDEX IF NOT EXISTS idx_construction_equipment_assets_status
  ON construction_equipment_assets(tenant_id, organization_id, status, category);

CREATE TABLE IF NOT EXISTS construction_equipment_assignments (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  equipment_id uuid NOT NULL,
  project_id uuid NOT NULL,
  site_id uuid,
  assigned_to uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  released_at timestamptz,
  assigned_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, equipment_id)
    REFERENCES construction_equipment_assets(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, project_id)
    REFERENCES construction_projects(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, project_id, site_id)
    REFERENCES construction_sites(tenant_id, organization_id, project_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  CHECK (ends_at IS NULL OR ends_at > starts_at),
  CHECK (released_at IS NULL OR released_at >= starts_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_construction_equipment_active_assignment
  ON construction_equipment_assignments(tenant_id, organization_id, equipment_id)
  WHERE released_at IS NULL;

CREATE TABLE IF NOT EXISTS construction_equipment_maintenance (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  equipment_id uuid NOT NULL,
  maintenance_type text NOT NULL CHECK (maintenance_type IN ('preventive','corrective','inspection')),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','in_progress','completed','cancelled')),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 2000),
  scheduled_at timestamptz NOT NULL,
  completed_at timestamptz,
  meter_value numeric(18,2) CHECK (meter_value IS NULL OR meter_value >= 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, equipment_id)
    REFERENCES construction_equipment_assets(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  CHECK ((status = 'completed' AND completed_at IS NOT NULL) OR (status <> 'completed' AND completed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_construction_equipment_maintenance_due
  ON construction_equipment_maintenance(tenant_id, organization_id, status, scheduled_at);

CREATE OR REPLACE FUNCTION guard_construction_purchase_request()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.tenant_id IS DISTINCT FROM NEW.tenant_id
     OR OLD.organization_id IS DISTINCT FROM NEW.organization_id
     OR OLD.project_id IS DISTINCT FROM NEW.project_id
     OR OLD.site_id IS DISTINCT FROM NEW.site_id
     OR OLD.request_code IS DISTINCT FROM NEW.request_code
     OR OLD.requested_by IS DISTINCT FROM NEW.requested_by THEN
    RAISE EXCEPTION 'BTP_PURCHASE_REQUEST_IDENTITY_IMMUTABLE';
  END IF;
  IF OLD.status IN ('submitted','approved','rejected','ordered','cancelled') THEN
    IF OLD.reason IS DISTINCT FROM NEW.reason OR OLD.needed_by IS DISTINCT FROM NEW.needed_by
       OR OLD.payload_sha256 IS DISTINCT FROM NEW.payload_sha256 THEN
      RAISE EXCEPTION 'BTP_PURCHASE_REQUEST_SUBMITTED_IMMUTABLE';
    END IF;
  END IF;
  IF OLD.status <> NEW.status AND NOT (
    (OLD.status = 'draft' AND NEW.status IN ('submitted','cancelled'))
    OR (OLD.status = 'submitted' AND NEW.status IN ('approved','rejected'))
    OR (OLD.status = 'approved' AND NEW.status = 'ordered')
  ) THEN
    RAISE EXCEPTION 'BTP_PURCHASE_REQUEST_TRANSITION_DENIED';
  END IF;
  NEW.version := OLD.version + 1;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_purchase_request_guard ON construction_purchase_requests;
CREATE TRIGGER trg_construction_purchase_request_guard
BEFORE UPDATE ON construction_purchase_requests
FOR EACH ROW EXECUTE FUNCTION guard_construction_purchase_request();

CREATE OR REPLACE FUNCTION guard_construction_purchase_request_item()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_status text;
DECLARE target_tenant text;
DECLARE target_org uuid;
DECLARE target_request uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_tenant := OLD.tenant_id;
    target_org := OLD.organization_id;
    target_request := OLD.request_id;
  ELSE
    target_tenant := NEW.tenant_id;
    target_org := NEW.organization_id;
    target_request := NEW.request_id;
  END IF;
  IF TG_OP = 'UPDATE' AND (
    OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR
    OLD.organization_id IS DISTINCT FROM NEW.organization_id OR
    OLD.request_id IS DISTINCT FROM NEW.request_id
  ) THEN
    RAISE EXCEPTION 'BTP_PURCHASE_REQUEST_ITEM_IDENTITY_IMMUTABLE';
  END IF;
  SELECT status INTO current_status FROM construction_purchase_requests
   WHERE tenant_id=target_tenant AND organization_id=target_org AND id=target_request
   FOR UPDATE;
  IF current_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'BTP_PURCHASE_REQUEST_ITEMS_LOCKED';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_purchase_request_item_insert ON construction_purchase_request_items;
CREATE TRIGGER trg_construction_purchase_request_item_insert
BEFORE INSERT ON construction_purchase_request_items
FOR EACH ROW EXECUTE FUNCTION guard_construction_purchase_request_item();
DROP TRIGGER IF EXISTS trg_construction_purchase_request_item_update ON construction_purchase_request_items;
CREATE TRIGGER trg_construction_purchase_request_item_update
BEFORE UPDATE OR DELETE ON construction_purchase_request_items
FOR EACH ROW EXECUTE FUNCTION guard_construction_purchase_request_item();

CREATE OR REPLACE FUNCTION decide_construction_purchase_request()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_row construction_purchase_requests%ROWTYPE;
BEGIN
  SELECT * INTO request_row FROM construction_purchase_requests
   WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id AND id=NEW.request_id
   FOR UPDATE;
  IF request_row.id IS NULL OR request_row.status <> 'submitted' THEN
    RAISE EXCEPTION 'BTP_PURCHASE_REQUEST_NOT_SUBMITTED';
  END IF;
  IF request_row.requested_by = NEW.approver_id THEN
    RAISE EXCEPTION 'BTP_PURCHASE_REQUEST_SELF_APPROVAL';
  END IF;
  IF request_row.payload_sha256 IS DISTINCT FROM NEW.payload_sha256 THEN
    RAISE EXCEPTION 'BTP_PURCHASE_REQUEST_PAYLOAD_MISMATCH';
  END IF;
  UPDATE construction_purchase_requests
     SET status=NEW.decision, decided_at=NEW.decided_at, decision_actor_id=NEW.approver_id
   WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id AND id=NEW.request_id;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_purchase_request_decision ON construction_purchase_request_approvals;
CREATE TRIGGER trg_construction_purchase_request_decision
BEFORE INSERT ON construction_purchase_request_approvals
FOR EACH ROW EXECUTE FUNCTION decide_construction_purchase_request();


CREATE OR REPLACE FUNCTION guard_construction_purchase_order()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_row construction_purchase_requests%ROWTYPE;
DECLARE supplier_status text;
BEGIN
  SELECT * INTO request_row FROM construction_purchase_requests
   WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id AND id=NEW.request_id
   FOR SHARE;
  IF request_row.id IS NULL OR request_row.status <> 'approved' THEN
    RAISE EXCEPTION 'BTP_PURCHASE_ORDER_REQUEST_NOT_APPROVED';
  END IF;
  IF request_row.project_id <> NEW.project_id OR request_row.site_id IS DISTINCT FROM NEW.site_id THEN
    RAISE EXCEPTION 'BTP_PURCHASE_ORDER_SCOPE_MISMATCH';
  END IF;
  SELECT status INTO supplier_status FROM construction_suppliers
   WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id AND id=NEW.supplier_id;
  IF supplier_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'BTP_PURCHASE_ORDER_SUPPLIER_NOT_ACTIVE';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_purchase_order_guard ON construction_purchase_orders;
CREATE TRIGGER trg_construction_purchase_order_guard
BEFORE INSERT ON construction_purchase_orders
FOR EACH ROW EXECUTE FUNCTION guard_construction_purchase_order();

CREATE OR REPLACE FUNCTION guard_construction_purchase_order_item()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_request uuid;
BEGIN
  SELECT request_id INTO expected_request FROM construction_purchase_orders
   WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id AND id=NEW.purchase_order_id;
  IF expected_request IS NULL THEN
    RAISE EXCEPTION 'BTP_PURCHASE_ORDER_NOT_FOUND';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM construction_purchase_request_items
     WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id
       AND request_id=expected_request AND id=NEW.request_item_id
  ) THEN
    RAISE EXCEPTION 'BTP_PURCHASE_ORDER_ITEM_REQUEST_MISMATCH';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_purchase_order_item_guard ON construction_purchase_order_items;
CREATE TRIGGER trg_construction_purchase_order_item_guard
BEFORE INSERT ON construction_purchase_order_items
FOR EACH ROW EXECUTE FUNCTION guard_construction_purchase_order_item();

CREATE OR REPLACE FUNCTION guard_construction_goods_receipt_item()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_order uuid;
DECLARE v_ordered_quantity numeric(18,3);
DECLARE already_received numeric(18,3);
DECLARE receipt_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND (
    OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR
    OLD.organization_id IS DISTINCT FROM NEW.organization_id OR
    OLD.receipt_id IS DISTINCT FROM NEW.receipt_id OR
    OLD.purchase_order_item_id IS DISTINCT FROM NEW.purchase_order_item_id
  ) THEN
    RAISE EXCEPTION 'BTP_GOODS_RECEIPT_ITEM_IDENTITY_IMMUTABLE';
  END IF;
  SELECT purchase_order_id INTO expected_order FROM construction_goods_receipts
   WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id AND id=NEW.receipt_id;
  IF expected_order IS NULL OR NOT EXISTS (
    SELECT 1 FROM construction_purchase_order_items
     WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id
       AND purchase_order_id=expected_order AND id=NEW.purchase_order_item_id
  ) THEN
    RAISE EXCEPTION 'BTP_GOODS_RECEIPT_ITEM_ORDER_MISMATCH';
  END IF;
  SELECT status INTO receipt_status FROM construction_goods_receipts
   WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id AND id=NEW.receipt_id
   FOR UPDATE;
  IF receipt_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'BTP_GOODS_RECEIPT_ITEMS_LOCKED';
  END IF;
  -- Serialize receipts for the same order line. Without this row lock, two
  -- concurrent draft receipts could both pass the cumulative quantity check.
  SELECT poi.ordered_quantity INTO v_ordered_quantity
    FROM construction_purchase_order_items AS poi
   WHERE poi.tenant_id=NEW.tenant_id
     AND poi.organization_id=NEW.organization_id
     AND poi.id=NEW.purchase_order_item_id
   FOR UPDATE;
  IF v_ordered_quantity IS NULL THEN
    RAISE EXCEPTION 'BTP_GOODS_RECEIPT_ITEM_ORDER_MISMATCH';
  END IF;
  SELECT COALESCE(sum(gri.accepted_quantity + gri.rejected_quantity),0) INTO already_received
    FROM construction_goods_receipt_items AS gri
    FROM construction_goods_receipt_items
   WHERE gri.tenant_id=NEW.tenant_id AND gri.organization_id=NEW.organization_id
     AND gri.purchase_order_item_id=NEW.purchase_order_item_id
     AND (TG_OP <> 'UPDATE' OR gri.id <> NEW.id);
  IF already_received + NEW.accepted_quantity + NEW.rejected_quantity > v_ordered_quantity THEN
    RAISE EXCEPTION 'BTP_GOODS_RECEIPT_QUANTITY_EXCEEDS_ORDER';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_goods_receipt_item_guard ON construction_goods_receipt_items;
CREATE TRIGGER trg_construction_goods_receipt_item_guard
BEFORE INSERT OR UPDATE ON construction_goods_receipt_items
FOR EACH ROW EXECUTE FUNCTION guard_construction_goods_receipt_item();


CREATE OR REPLACE FUNCTION guard_construction_goods_receipt()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.tenant_id IS DISTINCT FROM NEW.tenant_id
     OR OLD.organization_id IS DISTINCT FROM NEW.organization_id
     OR OLD.purchase_order_id IS DISTINCT FROM NEW.purchase_order_id
     OR OLD.receipt_code IS DISTINCT FROM NEW.receipt_code
     OR OLD.received_by IS DISTINCT FROM NEW.received_by THEN
    RAISE EXCEPTION 'BTP_GOODS_RECEIPT_IDENTITY_IMMUTABLE';
  END IF;
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'BTP_GOODS_RECEIPT_CONFIRMED_IMMUTABLE';
  END IF;
  IF OLD.status <> NEW.status AND NEW.status NOT IN ('confirmed','disputed','cancelled') THEN
    RAISE EXCEPTION 'BTP_GOODS_RECEIPT_TRANSITION_DENIED';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_goods_receipt_guard ON construction_goods_receipts;
CREATE TRIGGER trg_construction_goods_receipt_guard
BEFORE UPDATE ON construction_goods_receipts
FOR EACH ROW EXECUTE FUNCTION guard_construction_goods_receipt();

CREATE OR REPLACE FUNCTION guard_construction_goods_receipt_item_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt_status text;
DECLARE target_id uuid;
BEGIN
  target_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.receipt_id ELSE NEW.receipt_id END;
  SELECT status INTO receipt_status FROM construction_goods_receipts
   WHERE tenant_id=CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END
     AND organization_id=CASE WHEN TG_OP = 'DELETE' THEN OLD.organization_id ELSE NEW.organization_id END
     AND id=target_id FOR UPDATE;
  IF receipt_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'BTP_GOODS_RECEIPT_ITEMS_LOCKED';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_goods_receipt_item_mutation ON construction_goods_receipt_items;
CREATE TRIGGER trg_construction_goods_receipt_item_mutation
BEFORE UPDATE OR DELETE ON construction_goods_receipt_items
FOR EACH ROW EXECUTE FUNCTION guard_construction_goods_receipt_item_mutation();

CREATE OR REPLACE FUNCTION prevent_construction_btp_immutable_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'BTP_IMMUTABLE_RECORD';
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_purchase_approval_immutable ON construction_purchase_request_approvals;
CREATE TRIGGER trg_construction_purchase_approval_immutable
BEFORE UPDATE OR DELETE ON construction_purchase_request_approvals
FOR EACH ROW EXECUTE FUNCTION prevent_construction_btp_immutable_mutation();
DROP TRIGGER IF EXISTS trg_construction_inventory_movement_immutable ON construction_inventory_movements;
CREATE TRIGGER trg_construction_inventory_movement_immutable
BEFORE UPDATE OR DELETE ON construction_inventory_movements
FOR EACH ROW EXECUTE FUNCTION prevent_construction_btp_immutable_mutation();

CREATE OR REPLACE FUNCTION apply_construction_inventory_movement()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE balance_id uuid;
DECLARE current_quantity numeric(18,3);
BEGIN
  IF NEW.source_type = 'goods_receipt' AND NOT EXISTS (
    SELECT 1 FROM construction_goods_receipts
     WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id
       AND id=NEW.source_id AND status='confirmed'
  ) THEN
    RAISE EXCEPTION 'BTP_INVENTORY_RECEIPT_NOT_CONFIRMED';
  END IF;
  IF NEW.source_type = 'goods_receipt' AND NOT EXISTS (
    SELECT 1
      FROM construction_goods_receipts gr
      JOIN construction_purchase_orders po
        ON po.tenant_id=gr.tenant_id AND po.organization_id=gr.organization_id AND po.id=gr.purchase_order_id
     WHERE gr.tenant_id=NEW.tenant_id AND gr.organization_id=NEW.organization_id
       AND gr.id=NEW.source_id AND gr.status='confirmed'
       AND po.site_id=NEW.site_id
       AND NEW.quantity_delta = (
         SELECT COALESCE(sum(gri.accepted_quantity),0)
           FROM construction_goods_receipt_items gri
           JOIN construction_purchase_order_items poi
             ON poi.tenant_id=gri.tenant_id AND poi.organization_id=gri.organization_id AND poi.id=gri.purchase_order_item_id
          WHERE gri.tenant_id=NEW.tenant_id AND gri.organization_id=NEW.organization_id
            AND gri.receipt_id=gr.id AND poi.material_id=NEW.material_id
       )
  ) THEN
    RAISE EXCEPTION 'BTP_INVENTORY_RECEIPT_QUANTITY_MISMATCH';
  END IF;
  INSERT INTO construction_inventory_balances(id,tenant_id,organization_id,site_id,material_id,quantity)
  VALUES(gen_random_uuid(),NEW.tenant_id,NEW.organization_id,NEW.site_id,NEW.material_id,0)
  ON CONFLICT (tenant_id,organization_id,site_id,material_id) DO NOTHING;
  SELECT id,quantity INTO balance_id,current_quantity
    FROM construction_inventory_balances
   WHERE tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id
     AND site_id=NEW.site_id AND material_id=NEW.material_id
   FOR UPDATE;
  IF current_quantity + NEW.quantity_delta < 0 THEN
    RAISE EXCEPTION 'BTP_INVENTORY_NEGATIVE_STOCK';
  END IF;
  UPDATE construction_inventory_balances
     SET quantity=current_quantity + NEW.quantity_delta,updated_at=now()
   WHERE id=balance_id;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_inventory_movement_apply ON construction_inventory_movements;
CREATE TRIGGER trg_construction_inventory_movement_apply
AFTER INSERT ON construction_inventory_movements
FOR EACH ROW EXECUTE FUNCTION apply_construction_inventory_movement();

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'construction_suppliers','construction_materials','construction_purchase_requests',
    'construction_purchase_request_items','construction_purchase_request_approvals',
    'construction_purchase_orders','construction_purchase_order_items',
    'construction_goods_receipts','construction_goods_receipt_items',
    'construction_inventory_balances','construction_inventory_movements',
    'construction_equipment_assets','construction_equipment_assignments',
    'construction_equipment_maintenance'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',table_name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I',table_name || '_tenant_org_scope',table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id=public.tpay_current_tenant_id() AND organization_id=public.tpay_current_organization_id()) WITH CHECK (tenant_id=public.tpay_current_tenant_id() AND organization_id=public.tpay_current_organization_id())',
      table_name || '_tenant_org_scope',table_name
    );
  END LOOP;
END;
$$;

COMMENT ON TABLE construction_suppliers IS 'Scoped BTP supplier register; qualification does not imply contractual approval.';
COMMENT ON TABLE construction_purchase_requests IS 'Purchase demand workflow; submitted payload is hash-bound and cannot be silently edited.';
COMMENT ON TABLE construction_purchase_request_approvals IS 'Append-only maker-checker decisions bound to the exact submitted request hash.';
COMMENT ON TABLE construction_purchase_orders IS 'Operational purchase commitments only; never a Financial Core payable or ledger posting.';
COMMENT ON TABLE construction_goods_receipts IS 'Site receiving records; disputed and rejected quantities remain explicit.';
COMMENT ON TABLE construction_inventory_movements IS 'Append-only, idempotent stock movement journal; balance projection is transactionally maintained.';
COMMENT ON TABLE construction_equipment_assets IS 'Scoped equipment and vehicle register.';
COMMENT ON TABLE construction_equipment_assignments IS 'Equipment assignment history with one active assignment per asset.';
COMMENT ON TABLE construction_equipment_maintenance IS 'Preventive, corrective and inspection schedule; no financial ledger writes.';
