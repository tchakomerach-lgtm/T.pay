CREATE TABLE IF NOT EXISTS customer_field_handover_events (
  sequence bigserial PRIMARY KEY,
  id uuid NOT NULL UNIQUE,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  handover_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('proposed','approved','applied','expired','rejected')),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  correlation_id uuid NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  previous_event_hash char(64),
  event_hash char(64) NOT NULL CHECK (event_hash ~ '^[0-9a-f]{64}$'),
  FOREIGN KEY (organization_id,handover_id)
    REFERENCES customer_field_handover_cases (organization_id,id),
  UNIQUE (organization_id,handover_id,event_hash)
);
CREATE INDEX IF NOT EXISTS idx_customer_field_handover_events_timeline
  ON customer_field_handover_events (organization_id,handover_id,sequence);
ALTER TABLE customer_field_handover_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_field_handover_events FORCE ROW LEVEL SECURITY;
DO $policy$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname=current_schema() AND tablename='customer_field_handover_events' AND policyname='customer_field_handover_events_tenant_scope') THEN
  CREATE POLICY customer_field_handover_events_tenant_scope ON customer_field_handover_events
   USING (organization_id=nullif(current_setting('tpay.organization_id',true),'')::uuid)
   WITH CHECK (organization_id=nullif(current_setting('tpay.organization_id',true),'')::uuid);
 END IF;
END
$policy$;
CREATE OR REPLACE FUNCTION prevent_customer_field_handover_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN RAISE EXCEPTION 'FIELD_HANDOVER_AUDIT_APPEND_ONLY' USING ERRCODE='55000'; END
$function$;
DROP TRIGGER IF EXISTS customer_field_handover_events_immutable ON customer_field_handover_events;
CREATE TRIGGER customer_field_handover_events_immutable
 BEFORE UPDATE OR DELETE ON customer_field_handover_events
 FOR EACH ROW EXECUTE FUNCTION prevent_customer_field_handover_event_mutation();
