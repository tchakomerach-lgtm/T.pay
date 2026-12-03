-- BTP-006: transactional outbox for durable, tenant-scoped construction events.
-- Events are inserted by domain-table triggers in the same transaction as the business mutation.
-- Delivery is at-least-once; consumers MUST deduplicate by event id.

CREATE TABLE IF NOT EXISTS construction_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  aggregate_type text NOT NULL CHECK (aggregate_type IN ('project','site','task','site_diary')),
  aggregate_id uuid NOT NULL,
  aggregate_version integer NOT NULL CHECK (aggregate_version > 0),
  event_type text NOT NULL CHECK (event_type IN (
    'construction.project.created','construction.project.updated',
    'construction.site.created','construction.site.updated',
    'construction.task.created','construction.task.updated',
    'construction.site_diary.recorded'
  )),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version > 0),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','leased','published','dead')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 12),
  lease_token uuid,
  lease_expires_at timestamptz,
  published_at timestamptz,
  last_error text,
  FOREIGN KEY (tenant_id, organization_id)
    REFERENCES tpay_organization_tenants(tenant_id, organization_id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, aggregate_type, aggregate_id, aggregate_version, event_type),
  CHECK ((status = 'leased' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL) OR (status <> 'leased' AND lease_token IS NULL AND lease_expires_at IS NULL)),
  CHECK ((status = 'published') = (published_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_construction_outbox_delivery
  ON construction_outbox(tenant_id, organization_id, available_at, occurred_at)
  WHERE status IN ('pending','leased');
CREATE INDEX IF NOT EXISTS idx_construction_outbox_aggregate
  ON construction_outbox(tenant_id, organization_id, aggregate_type, aggregate_id, aggregate_version);

CREATE OR REPLACE FUNCTION guard_construction_outbox_update()
RETURNS trigger LANGUAGE plpgsql AS $outbox_guard$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CONSTRUCTION_OUTBOX_DELETE_DENIED';
  END IF;
  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.tenant_id IS DISTINCT FROM NEW.tenant_id
     OR OLD.organization_id IS DISTINCT FROM NEW.organization_id
     OR OLD.aggregate_type IS DISTINCT FROM NEW.aggregate_type
     OR OLD.aggregate_id IS DISTINCT FROM NEW.aggregate_id
     OR OLD.aggregate_version IS DISTINCT FROM NEW.aggregate_version
     OR OLD.event_type IS DISTINCT FROM NEW.event_type
     OR OLD.schema_version IS DISTINCT FROM NEW.schema_version
     OR OLD.payload IS DISTINCT FROM NEW.payload
     OR OLD.occurred_at IS DISTINCT FROM NEW.occurred_at THEN
    RAISE EXCEPTION 'CONSTRUCTION_OUTBOX_ENVELOPE_IMMUTABLE';
  END IF;
  IF OLD.status = 'published' THEN
    RAISE EXCEPTION 'CONSTRUCTION_OUTBOX_PUBLISHED_IMMUTABLE';
  END IF;
  IF OLD.status = 'dead' AND NEW.status <> 'dead' THEN
    RAISE EXCEPTION 'CONSTRUCTION_OUTBOX_DEAD_LETTER_IMMUTABLE';
  END IF;
  IF NOT (
    (OLD.status = 'pending' AND NEW.status = 'leased')
    OR (OLD.status = 'leased' AND NEW.status IN ('leased','pending','published','dead'))
  ) THEN
    RAISE EXCEPTION 'CONSTRUCTION_OUTBOX_DELIVERY_TRANSITION_DENIED';
  END IF;
  RETURN NEW;
END;
$outbox_guard$;
DROP TRIGGER IF EXISTS trg_construction_outbox_guard ON construction_outbox;
CREATE TRIGGER trg_construction_outbox_guard
BEFORE UPDATE OR DELETE ON construction_outbox
FOR EACH ROW EXECUTE FUNCTION guard_construction_outbox_update();

CREATE OR REPLACE FUNCTION claim_construction_outbox(p_limit integer DEFAULT 25, p_lease_seconds integer DEFAULT 60)
RETURNS SETOF construction_outbox
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $claim_outbox$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100
     OR p_lease_seconds IS NULL OR p_lease_seconds < 5 OR p_lease_seconds > 300 THEN
    RAISE EXCEPTION 'CONSTRUCTION_OUTBOX_CLAIM_ARGUMENT_INVALID';
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT id
      FROM construction_outbox
     WHERE tenant_id = public.tpay_current_tenant_id()
       AND organization_id = public.tpay_current_organization_id()
       AND status IN ('pending','leased')
       AND available_at <= clock_timestamp()
       AND (lease_expires_at IS NULL OR lease_expires_at <= clock_timestamp())
       AND attempt_count < 12
     ORDER BY occurred_at, id
     FOR UPDATE SKIP LOCKED
     LIMIT p_limit
  )
  UPDATE construction_outbox AS outbox
     SET status = 'leased',
         lease_token = gen_random_uuid(),
         lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
         attempt_count = outbox.attempt_count + 1
    FROM candidates
   WHERE outbox.id = candidates.id
  RETURNING outbox.*;
END;
$claim_outbox$;

CREATE OR REPLACE FUNCTION acknowledge_construction_outbox(p_event_id uuid, p_lease_token uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $ack_outbox$
DECLARE changed integer;
BEGIN
  UPDATE construction_outbox
     SET status = 'published',
         published_at = clock_timestamp(),
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error = NULL
   WHERE id = p_event_id
     AND tenant_id = public.tpay_current_tenant_id()
     AND organization_id = public.tpay_current_organization_id()
     AND status = 'leased'
     AND lease_token = p_lease_token
     AND lease_expires_at > clock_timestamp();
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$ack_outbox$;

CREATE OR REPLACE FUNCTION fail_construction_outbox(p_event_id uuid, p_lease_token uuid, p_retry_seconds integer, p_error text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fail_outbox$
DECLARE changed integer;
BEGIN
  IF p_retry_seconds IS NULL OR p_retry_seconds < 1 OR p_retry_seconds > 3600 THEN
    RAISE EXCEPTION 'CONSTRUCTION_OUTBOX_RETRY_ARGUMENT_INVALID';
  END IF;
  UPDATE construction_outbox
     SET status = CASE WHEN attempt_count >= 12 THEN 'dead' ELSE 'pending' END,
         available_at = clock_timestamp() + make_interval(secs => p_retry_seconds),
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error = left(coalesce(p_error, 'delivery_failed'), 500)
   WHERE id = p_event_id
     AND tenant_id = public.tpay_current_tenant_id()
     AND organization_id = public.tpay_current_organization_id()
     AND status = 'leased'
     AND lease_token = p_lease_token;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$fail_outbox$;

CREATE OR REPLACE FUNCTION emit_construction_outbox_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $emit_outbox$
DECLARE
  event_name text;
  entity_kind text;
  entity_id uuid;
  entity_version integer;
  project_id uuid;
  site_id uuid;
  event_payload jsonb;
BEGIN
  entity_id := NEW.id;
  entity_version := NEW.version;
  IF TG_TABLE_NAME = 'construction_projects' THEN
    entity_kind := 'project';
    project_id := NEW.id;
    site_id := NULL;
    event_name := CASE WHEN TG_OP = 'INSERT' THEN 'construction.project.created' ELSE 'construction.project.updated' END;
  ELSIF TG_TABLE_NAME = 'construction_sites' THEN
    entity_kind := 'site';
    project_id := NEW.project_id;
    site_id := NEW.id;
    event_name := CASE WHEN TG_OP = 'INSERT' THEN 'construction.site.created' ELSE 'construction.site.updated' END;
  ELSIF TG_TABLE_NAME = 'construction_tasks' THEN
    entity_kind := 'task';
    project_id := NEW.project_id;
    site_id := NEW.site_id;
    event_name := CASE WHEN TG_OP = 'INSERT' THEN 'construction.task.created' ELSE 'construction.task.updated' END;
  ELSIF TG_TABLE_NAME = 'construction_site_diary_entries' THEN
    entity_kind := 'site_diary';
    project_id := NEW.project_id;
    site_id := NEW.site_id;
    event_name := 'construction.site_diary.recorded';
  ELSE
    RAISE EXCEPTION 'CONSTRUCTION_OUTBOX_SOURCE_UNSUPPORTED';
  END IF;

  event_payload := jsonb_build_object(
    'entityId', entity_id,
    'projectId', project_id,
    'siteId', site_id,
    'status', NEW.status,
    'version', entity_version
  );

  INSERT INTO construction_outbox (
    tenant_id, organization_id, aggregate_type, aggregate_id, aggregate_version,
    event_type, schema_version, payload
  ) VALUES (
    NEW.tenant_id, NEW.organization_id, entity_kind, entity_id, entity_version,
    event_name, 1, event_payload
  )
  ON CONFLICT (tenant_id, organization_id, aggregate_type, aggregate_id, aggregate_version, event_type) DO NOTHING;

  RETURN NEW;
END;
$emit_outbox$;

DROP TRIGGER IF EXISTS trg_construction_projects_outbox ON construction_projects;
CREATE TRIGGER trg_construction_projects_outbox
AFTER INSERT OR UPDATE ON construction_projects
FOR EACH ROW EXECUTE FUNCTION emit_construction_outbox_event();

DROP TRIGGER IF EXISTS trg_construction_sites_outbox ON construction_sites;
CREATE TRIGGER trg_construction_sites_outbox
AFTER INSERT OR UPDATE ON construction_sites
FOR EACH ROW EXECUTE FUNCTION emit_construction_outbox_event();

DROP TRIGGER IF EXISTS trg_construction_tasks_outbox ON construction_tasks;
CREATE TRIGGER trg_construction_tasks_outbox
AFTER INSERT OR UPDATE ON construction_tasks
FOR EACH ROW EXECUTE FUNCTION emit_construction_outbox_event();

DROP TRIGGER IF EXISTS trg_construction_site_diary_outbox ON construction_site_diary_entries;
CREATE TRIGGER trg_construction_site_diary_outbox
AFTER INSERT ON construction_site_diary_entries
FOR EACH ROW EXECUTE FUNCTION emit_construction_outbox_event();

ALTER TABLE construction_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE construction_outbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS construction_outbox_tenant_org_scope ON construction_outbox;
CREATE POLICY construction_outbox_tenant_org_scope ON construction_outbox
  USING (tenant_id = public.tpay_current_tenant_id() AND organization_id = public.tpay_current_organization_id())
  WITH CHECK (tenant_id = public.tpay_current_tenant_id() AND organization_id = public.tpay_current_organization_id());

COMMENT ON TABLE construction_outbox IS 'Transactional, tenant-scoped, append-only BTP event envelope. Delivery is at-least-once; consumers deduplicate by event id.';
COMMENT ON FUNCTION claim_construction_outbox(integer, integer) IS 'Claims only the current tenant/organization events using row locks and SKIP LOCKED.';
COMMENT ON FUNCTION acknowledge_construction_outbox(uuid, uuid) IS 'Acknowledges a leased event only with its exact lease token and current tenant/organization scope.';
