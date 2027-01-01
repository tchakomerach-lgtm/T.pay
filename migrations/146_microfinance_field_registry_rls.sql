-- Enforce tenant isolation for all operational field-registry tables.
-- Every API operation must run in a transaction with tpay.organization_id set locally.
DO $migration$
DECLARE
  table_name text;
  policy_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'customer_field_profiles',
    'customer_field_locations',
    'customer_field_routes',
    'customer_field_assignments',
    'customer_field_visit_events',
    'customer_field_handover_cases',
    'customer_field_handover_items',
    'customer_field_agent_bindings'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    policy_name := table_name || '_tenant_scope';
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = current_schema()
        AND tablename = table_name
        AND policyname = policy_name
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON %I USING (organization_id = nullif(current_setting(''tpay.organization_id'', true), '''')::uuid) WITH CHECK (organization_id = nullif(current_setting(''tpay.organization_id'', true), '''')::uuid)',
        policy_name,
        table_name
      );
    END IF;
  END LOOP;
END
$migration$;
