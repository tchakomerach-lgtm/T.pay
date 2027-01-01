-- Durable, organization-scoped Microfinance operational event stream.
-- This stream contains operational metadata only. Financial balances remain owned by Financial Core.

CREATE TABLE IF NOT EXISTS microfinance_realtime_stream_cursors (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  last_sequence bigint NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS microfinance_realtime_events (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  stream_sequence bigint NOT NULL CHECK (stream_sequence > 0),
  event_type text NOT NULL CHECK (event_type IN (
    'field.visit.recorded',
    'field.device.enrollment_approved',
    'field.device.revoked',
    'field.handover.applied'
  )),
  entity_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  payload_hash char(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, stream_sequence)
);

CREATE INDEX IF NOT EXISTS idx_microfinance_realtime_events_stream
  ON microfinance_realtime_events (organization_id, stream_sequence);
CREATE INDEX IF NOT EXISTS idx_microfinance_realtime_events_created
  ON microfinance_realtime_events (organization_id, created_at);

ALTER TABLE microfinance_realtime_stream_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE microfinance_realtime_stream_cursors FORCE ROW LEVEL SECURITY;
ALTER TABLE microfinance_realtime_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE microfinance_realtime_events FORCE ROW LEVEL SECURITY;

DO $policy$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname=current_schema()
      AND tablename='microfinance_realtime_stream_cursors'
      AND policyname='microfinance_realtime_cursor_tenant_scope'
  ) THEN
    CREATE POLICY microfinance_realtime_cursor_tenant_scope
      ON microfinance_realtime_stream_cursors
      USING (organization_id=nullif(current_setting('tpay.organization_id',true),'')::uuid)
      WITH CHECK (organization_id=nullif(current_setting('tpay.organization_id',true),'')::uuid);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname=current_schema()
      AND tablename='microfinance_realtime_events'
      AND policyname='microfinance_realtime_events_tenant_scope'
  ) THEN
    CREATE POLICY microfinance_realtime_events_tenant_scope
      ON microfinance_realtime_events
      USING (organization_id=nullif(current_setting('tpay.organization_id',true),'')::uuid)
      WITH CHECK (organization_id=nullif(current_setting('tpay.organization_id',true),'')::uuid);
  END IF;
END
$policy$;
