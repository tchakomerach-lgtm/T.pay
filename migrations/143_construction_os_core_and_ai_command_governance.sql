-- Construction OS BTP-003: scoped projects, sites, tasks and AI command approvals.
-- This migration creates persistence boundaries only; HTTP/API activation remains a separate gate.

CREATE TABLE IF NOT EXISTS construction_projects (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  code text NOT NULL CHECK (length(btrim(code)) BETWEEN 1 AND 64),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
  description text,
  client_id uuid,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','completed','archived')),
  currency char(3) NOT NULL DEFAULT 'XOF' CHECK (currency ~ '^[A-Z]{3}$'),
  planned_start_date date,
  planned_end_date date,
  site_address text,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id)
    REFERENCES tpay_organization_tenants(tenant_id, organization_id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, code),
  CHECK (planned_end_date IS NULL OR planned_start_date IS NULL OR planned_end_date >= planned_start_date)
);
CREATE INDEX IF NOT EXISTS idx_construction_projects_scope_status
  ON construction_projects(tenant_id, organization_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS construction_sites (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  code text NOT NULL CHECK (length(btrim(code)) BETWEEN 1 AND 64),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
  address text,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','mobilizing','active','suspended','closed')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, project_id)
    REFERENCES construction_projects(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, project_id, id),
  UNIQUE (tenant_id, organization_id, project_id, code)
);
CREATE INDEX IF NOT EXISTS idx_construction_sites_project
  ON construction_sites(tenant_id, organization_id, project_id, status);

CREATE TABLE IF NOT EXISTS construction_tasks (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  site_id uuid,
  parent_task_id uuid,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 240),
  description text,
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','blocked','done','cancelled')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  assigned_to uuid,
  due_date date,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, project_id)
    REFERENCES construction_projects(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, project_id, site_id)
    REFERENCES construction_sites(tenant_id, organization_id, project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, project_id, parent_task_id)
    REFERENCES construction_tasks(tenant_id, organization_id, project_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, project_id, id),
  CHECK (parent_task_id IS NULL OR parent_task_id <> id)
);
CREATE INDEX IF NOT EXISTS idx_construction_tasks_project_status
  ON construction_tasks(tenant_id, organization_id, project_id, status, due_date);
CREATE INDEX IF NOT EXISTS idx_construction_tasks_assignee
  ON construction_tasks(tenant_id, organization_id, assigned_to, due_date)
  WHERE assigned_to IS NOT NULL;

CREATE TABLE IF NOT EXISTS construction_site_diary_entries (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  site_id uuid NOT NULL,
  entry_date date NOT NULL,
  weather_summary text,
  work_summary text NOT NULL CHECK (length(btrim(work_summary)) BETWEEN 1 AND 8000),
  blockers jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(blockers) = 'array'),
  crew_count integer CHECK (crew_count IS NULL OR crew_count BETWEEN 0 AND 10000),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','rejected')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, project_id)
    REFERENCES construction_projects(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, project_id, site_id)
    REFERENCES construction_sites(tenant_id, organization_id, project_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id)
);
CREATE INDEX IF NOT EXISTS idx_construction_site_diary_site_date
  ON construction_site_diary_entries(tenant_id, organization_id, site_id, entry_date DESC);

CREATE TABLE IF NOT EXISTS construction_ai_commands (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  created_by uuid NOT NULL,
  command_kind text NOT NULL CHECK (command_kind IN (
    'project.create','project.update','task.create','task.update','site_diary.create',
    'purchase_request.create','budget_revision.propose','invoice_draft.prepare'
  )),
  risk text NOT NULL CHECK (risk IN ('low','medium','high')),
  required_permission text NOT NULL,
  target_id text,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  payload_sha256 char(64) NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 16 AND 200),
  status text NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('ready','pending_approval','executed','rejected','expired')),
  result_jsonb jsonb,
  expires_at timestamptz NOT NULL,
  executed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  FOREIGN KEY (tenant_id, organization_id)
    REFERENCES tpay_organization_tenants(tenant_id, organization_id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, idempotency_key),
  CHECK (expires_at > created_at),
  CHECK ((status = 'executed') = (executed_at IS NOT NULL)),
  CHECK (status <> 'executed' OR result_jsonb IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_construction_ai_commands_pending
  ON construction_ai_commands(tenant_id, organization_id, created_at)
  WHERE status = 'pending_approval';

CREATE TABLE IF NOT EXISTS construction_ai_command_approvals (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  command_id uuid NOT NULL,
  approver_id uuid NOT NULL,
  payload_sha256 char(64) NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  mfa_verified_at timestamptz NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, command_id)
    REFERENCES construction_ai_commands(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, command_id, approver_id)
);
CREATE INDEX IF NOT EXISTS idx_construction_ai_approvals_command
  ON construction_ai_command_approvals(tenant_id, organization_id, command_id, approved_at);

CREATE OR REPLACE FUNCTION guard_construction_ai_command_approval()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  command_row construction_ai_commands%ROWTYPE;
BEGIN
  SELECT * INTO command_row
    FROM construction_ai_commands
    WHERE tenant_id = NEW.tenant_id
      AND organization_id = NEW.organization_id
      AND id = NEW.command_id
    FOR UPDATE;
  IF NOT FOUND OR command_row.status <> 'pending_approval'
     OR command_row.expires_at <= NEW.approved_at
     OR command_row.created_by = NEW.approver_id
     OR command_row.payload_sha256 <> NEW.payload_sha256 THEN
    RAISE EXCEPTION 'CONSTRUCTION_AI_APPROVAL_REJECTED';
  END IF;
  IF NEW.mfa_verified_at > NEW.approved_at
     OR NEW.mfa_verified_at < NEW.approved_at - interval '5 minutes' THEN
    RAISE EXCEPTION 'CONSTRUCTION_AI_APPROVAL_MFA_STALE';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_ai_command_approval_guard ON construction_ai_command_approvals;
CREATE TRIGGER trg_construction_ai_command_approval_guard
BEFORE INSERT ON construction_ai_command_approvals
FOR EACH ROW EXECUTE FUNCTION guard_construction_ai_command_approval();

CREATE OR REPLACE FUNCTION guard_construction_ai_command_update()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.tenant_id IS DISTINCT FROM NEW.tenant_id
     OR OLD.organization_id IS DISTINCT FROM NEW.organization_id
     OR OLD.created_by IS DISTINCT FROM NEW.created_by
     OR OLD.command_kind IS DISTINCT FROM NEW.command_kind
     OR OLD.risk IS DISTINCT FROM NEW.risk
     OR OLD.required_permission IS DISTINCT FROM NEW.required_permission
     OR OLD.target_id IS DISTINCT FROM NEW.target_id
     OR OLD.payload IS DISTINCT FROM NEW.payload
     OR OLD.payload_sha256 IS DISTINCT FROM NEW.payload_sha256
     OR OLD.idempotency_key IS DISTINCT FROM NEW.idempotency_key
     OR OLD.expires_at IS DISTINCT FROM NEW.expires_at THEN
    RAISE EXCEPTION 'CONSTRUCTION_AI_COMMAND_IMMUTABLE_FIELDS';
  END IF;
  IF OLD.status <> NEW.status AND NOT (
    OLD.status IN ('ready','pending_approval') AND NEW.status IN ('executed','rejected','expired')
  ) THEN
    RAISE EXCEPTION 'CONSTRUCTION_AI_COMMAND_TRANSITION_DENIED';
  END IF;
  IF OLD.status = 'executed' AND (NEW.executed_at IS DISTINCT FROM OLD.executed_at OR NEW.result_jsonb IS DISTINCT FROM OLD.result_jsonb) THEN
    RAISE EXCEPTION 'CONSTRUCTION_AI_COMMAND_EXECUTION_IMMUTABLE';
  END IF;
  NEW.version := OLD.version + 1;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_ai_command_update_guard ON construction_ai_commands;
CREATE TRIGGER trg_construction_ai_command_update_guard
BEFORE UPDATE ON construction_ai_commands
FOR EACH ROW EXECUTE FUNCTION guard_construction_ai_command_update();

CREATE OR REPLACE FUNCTION prevent_construction_ai_approval_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'CONSTRUCTION_AI_APPROVAL_IMMUTABLE';
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_ai_approval_immutable ON construction_ai_command_approvals;
CREATE TRIGGER trg_construction_ai_approval_immutable
BEFORE UPDATE OR DELETE ON construction_ai_command_approvals
FOR EACH ROW EXECUTE FUNCTION prevent_construction_ai_approval_mutation();

CREATE TABLE IF NOT EXISTS construction_ai_request_events (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  request_id text NOT NULL CHECK (length(btrim(request_id)) BETWEEN 16 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id)
    REFERENCES tpay_organization_tenants(tenant_id, organization_id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_construction_ai_request_events_actor_time
  ON construction_ai_request_events(tenant_id, organization_id, actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_construction_ai_request_events_org_time
  ON construction_ai_request_events(tenant_id, organization_id, created_at DESC);
CREATE OR REPLACE FUNCTION prevent_construction_ai_request_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $request_event$
BEGIN
  RAISE EXCEPTION 'CONSTRUCTION_AI_REQUEST_EVENT_IMMUTABLE';
END;
$request_event$;
DROP TRIGGER IF EXISTS trg_construction_ai_request_event_immutable ON construction_ai_request_events;
CREATE TRIGGER trg_construction_ai_request_event_immutable
BEFORE UPDATE OR DELETE ON construction_ai_request_events
FOR EACH ROW EXECUTE FUNCTION prevent_construction_ai_request_event_mutation();

CREATE TABLE IF NOT EXISTS construction_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  action text NOT NULL,
  reason text NOT NULL,
  correlation_id text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id)
    REFERENCES tpay_organization_tenants(tenant_id, organization_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_construction_audit_scope
  ON construction_audit(tenant_id, organization_id, occurred_at DESC);
CREATE OR REPLACE FUNCTION prevent_construction_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'CONSTRUCTION_AUDIT_IMMUTABLE';
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_audit_immutable ON construction_audit;
CREATE TRIGGER trg_construction_audit_immutable
BEFORE UPDATE OR DELETE ON construction_audit
FOR EACH ROW EXECUTE FUNCTION prevent_construction_audit_mutation();

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'construction_projects','construction_sites','construction_tasks','construction_site_diary_entries',
    'construction_ai_commands','construction_ai_command_approvals','construction_ai_request_events','construction_audit'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', table_name || '_tenant_org_scope', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = public.tpay_current_tenant_id() AND organization_id = public.tpay_current_organization_id()) WITH CHECK (tenant_id = public.tpay_current_tenant_id() AND organization_id = public.tpay_current_organization_id())',
      table_name || '_tenant_org_scope', table_name
    );
  END LOOP;
END;
$$;

COMMENT ON TABLE construction_projects IS 'BTP projects; every row is fenced by verified tenant and organization scope.';
COMMENT ON TABLE construction_sites IS 'BTP sites; composite FK guarantees the site belongs to its scoped project.';
COMMENT ON TABLE construction_tasks IS 'BTP tasks; composite FKs prevent cross-project site and parent-task references.';
COMMENT ON TABLE construction_site_diary_entries IS 'Appendable BTP site diary drafts scoped to the exact project and site.';
COMMENT ON TABLE construction_ai_request_events IS 'Append-only request-rate ledger for BTP AI calls; no prompt content is stored.';
COMMENT ON TABLE construction_ai_commands IS 'Immutable AI command proposals; only execution state may transition after approval policy.';
COMMENT ON TABLE construction_ai_command_approvals IS 'Append-only human approvals bound to exact payload hash, different approver and recent MFA.';
COMMENT ON TABLE construction_audit IS 'Append-only audit for Construction OS business and AI command actions.';
