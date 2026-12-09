-- BTP-012 tranche 2: audited client access lifecycle.
CREATE TABLE IF NOT EXISTS construction_client_access_audit (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  client_subject_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('grant','revoke')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,organization_id,project_id)
    REFERENCES construction_projects(tenant_id,organization_id,id) ON DELETE RESTRICT,
  UNIQUE (tenant_id,organization_id,id)
);
ALTER TABLE construction_client_access_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE construction_client_access_audit FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS construction_client_access_audit_tenant_org_scope ON construction_client_access_audit;
CREATE POLICY construction_client_access_audit_tenant_org_scope
 ON construction_client_access_audit
 USING (tenant_id=public.tpay_current_tenant_id() AND organization_id=public.tpay_current_organization_id())
 WITH CHECK (tenant_id=public.tpay_current_tenant_id() AND organization_id=public.tpay_current_organization_id());

CREATE OR REPLACE FUNCTION prevent_construction_client_access_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'BTP_CLIENT_ACCESS_AUDIT_IMMUTABLE';
END;
$$;
DROP TRIGGER IF EXISTS trg_construction_client_access_audit_immutable ON construction_client_access_audit;
CREATE TRIGGER trg_construction_client_access_audit_immutable
BEFORE UPDATE OR DELETE ON construction_client_access_audit
FOR EACH ROW EXECUTE FUNCTION prevent_construction_client_access_audit_mutation();

COMMENT ON TABLE construction_client_access_audit IS 'Append-only audit of client project grants and revocations.';
