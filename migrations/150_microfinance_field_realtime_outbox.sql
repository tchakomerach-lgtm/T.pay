-- MF-REALTIME-001: tenant-scoped durable field events and transactional outbox.
-- Append this event in the SAME business transaction as the field operation.
CREATE TABLE IF NOT EXISTS microfinance_field_stream_cursors (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  last_sequence bigint NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS microfinance_field_events (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  stream_sequence bigint NOT NULL CHECK (stream_sequence > 0),
  event_type text NOT NULL CHECK (event_type IN (
    'field.visit.recorded','field.device.revoked','field.handover.applied',
    'field.route.updated','field.collection.recorded','field.incident.created'
  )),
  aggregate_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 12 AND 128),
  correlation_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  dispatch_state text NOT NULL DEFAULT 'PENDING'
    CHECK (dispatch_state IN ('PENDING','CLAIMED','SENT','DEAD')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  claimed_by text,
  claimed_at timestamptz,
  sent_at timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, stream_sequence),
  UNIQUE (organization_id, idempotency_key),
  CHECK ((dispatch_state = 'CLAIMED') = (claimed_by IS NOT NULL AND claimed_at IS NOT NULL)),
  CHECK (dispatch_state <> 'SENT' OR sent_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_mf_field_events_dispatch
  ON microfinance_field_events (organization_id, available_at, stream_sequence)
  WHERE dispatch_state IN ('PENDING','CLAIMED');
CREATE INDEX IF NOT EXISTS idx_mf_field_events_replay
  ON microfinance_field_events (organization_id, stream_sequence);

ALTER TABLE microfinance_field_stream_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE microfinance_field_stream_cursors FORCE ROW LEVEL SECURITY;
ALTER TABLE microfinance_field_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE microfinance_field_events FORCE ROW LEVEL SECURITY;

DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname=current_schema()
    AND tablename='microfinance_field_stream_cursors' AND policyname='mf_field_stream_tenant_scope') THEN
    CREATE POLICY mf_field_stream_tenant_scope ON microfinance_field_stream_cursors
      USING (organization_id = nullif(current_setting('tpay.organization_id', true),'')::uuid)
      WITH CHECK (organization_id = nullif(current_setting('tpay.organization_id', true),'')::uuid);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname=current_schema()
    AND tablename='microfinance_field_events' AND policyname='mf_field_events_tenant_scope') THEN
    CREATE POLICY mf_field_events_tenant_scope ON microfinance_field_events
      USING (organization_id = nullif(current_setting('tpay.organization_id', true),'')::uuid)
      WITH CHECK (organization_id = nullif(current_setting('tpay.organization_id', true),'')::uuid);
  END IF;
END
$migration$;

-- Events are immutable after insertion. Dispatcher columns are the only mutable fields.
CREATE OR REPLACE FUNCTION prevent_microfinance_field_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'MICROFINANCE_FIELD_EVENT_APPEND_ONLY';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.stream_sequence IS DISTINCT FROM OLD.stream_sequence
    OR NEW.event_type IS DISTINCT FROM OLD.event_type
    OR NEW.aggregate_id IS DISTINCT FROM OLD.aggregate_id
    OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
    OR NEW.occurred_at IS DISTINCT FROM OLD.occurred_at
    OR NEW.payload IS DISTINCT FROM OLD.payload
    OR NEW.payload_hash IS DISTINCT FROM OLD.payload_hash
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'MICROFINANCE_FIELD_EVENT_IMMUTABLE';
  END IF;
  RETURN NEW;
END
$function$;
DROP TRIGGER IF EXISTS trg_mf_field_events_immutable ON microfinance_field_events;
CREATE TRIGGER trg_mf_field_events_immutable
  BEFORE UPDATE OR DELETE ON microfinance_field_events
  FOR EACH ROW EXECUTE FUNCTION prevent_microfinance_field_event_mutation();
