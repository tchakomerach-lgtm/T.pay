-- 145: enforce partner-level RLS on microfinance reconciliation records.
-- Organization and partner context must be set transaction-locally by the trusted API.
CREATE OR REPLACE FUNCTION public.tpay_current_microfinance_id()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $function$
  SELECT NULLIF(current_setting('tpay.microfinance_id', true), '')::uuid
$function$;

COMMENT ON FUNCTION public.tpay_current_microfinance_id() IS
  'Returns the authenticated microfinance partner scope from transaction-local server context; NULL when absent so partner RLS denies access.';

ALTER TABLE community_tontine_mf_reconciliation ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_tontine_mf_reconciliation FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS community_tontine_mf_reconciliation_org_partner_access ON community_tontine_mf_reconciliation;
CREATE POLICY community_tontine_mf_reconciliation_org_partner_access
  ON community_tontine_mf_reconciliation
  AS PERMISSIVE
  FOR ALL
  USING (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
  )
  WITH CHECK (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
  );

DROP POLICY IF EXISTS community_tontine_mf_reconciliation_partner_fence ON community_tontine_mf_reconciliation;
CREATE POLICY community_tontine_mf_reconciliation_partner_fence
  ON community_tontine_mf_reconciliation
  AS RESTRICTIVE
  FOR ALL
  USING (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
  )
  WITH CHECK (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
  );

COMMENT ON POLICY community_tontine_mf_reconciliation_partner_fence ON community_tontine_mf_reconciliation IS
  'Restrictive tenant and partner fence: no reconciliation row is visible or writable without matching transaction-local organization and microfinance context.';
