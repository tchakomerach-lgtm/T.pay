-- P052/BTP-006: enforce transaction-local tenant and organization isolation
-- on the shared durable realtime stream. Callers must set both values from a
-- validated principal before append, replay, compaction or sync acceptance.

ALTER TABLE education_realtime_stream_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE education_realtime_stream_cursors FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS education_realtime_stream_cursors_scope ON education_realtime_stream_cursors;
CREATE POLICY education_realtime_stream_cursors_scope
  ON education_realtime_stream_cursors
  FOR ALL
  USING (
    tenant_id = public.tpay_current_tenant_id()
    AND organization_id = public.tpay_current_organization_id()::text
  )
  WITH CHECK (
    tenant_id = public.tpay_current_tenant_id()
    AND organization_id = public.tpay_current_organization_id()::text
  );

ALTER TABLE education_realtime_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE education_realtime_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS education_realtime_events_scope ON education_realtime_events;
CREATE POLICY education_realtime_events_scope
  ON education_realtime_events
  FOR ALL
  USING (
    tenant_id = public.tpay_current_tenant_id()
    AND organization_id = public.tpay_current_organization_id()::text
  )
  WITH CHECK (
    tenant_id = public.tpay_current_tenant_id()
    AND organization_id = public.tpay_current_organization_id()::text
  );

COMMENT ON POLICY education_realtime_stream_cursors_scope ON education_realtime_stream_cursors IS
  'Realtime sequence cursors are visible only inside the transaction-local authenticated tenant and organization.';
COMMENT ON POLICY education_realtime_events_scope ON education_realtime_events IS
  'Durable realtime events are visible only inside the transaction-local authenticated tenant and organization.';
