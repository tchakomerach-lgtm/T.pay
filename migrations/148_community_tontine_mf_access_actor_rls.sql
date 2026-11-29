-- 148: enforce actor-bound partner RLS on microfinance access grants.
CREATE OR REPLACE FUNCTION public.tpay_current_microfinance_actor_id()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $function$
  SELECT NULLIF(current_setting('tpay.microfinance_actor_id', true), '')::uuid
$function$;

COMMENT ON FUNCTION public.tpay_current_microfinance_actor_id() IS
  'Returns the authenticated staff actor bound to the active microfinance grant context; NULL when absent so RLS denies access.';

ALTER TABLE community_tontine_mf_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_tontine_mf_access FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS community_tontine_mf_access_actor_partner_access ON community_tontine_mf_access;
CREATE POLICY community_tontine_mf_access_actor_partner_access
  ON community_tontine_mf_access
  AS PERMISSIVE
  FOR ALL
  USING (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
    AND actor_id = public.tpay_current_microfinance_actor_id()
  )
  WITH CHECK (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
    AND actor_id = public.tpay_current_microfinance_actor_id()
  );

DROP POLICY IF EXISTS community_tontine_mf_access_actor_partner_fence ON community_tontine_mf_access;
CREATE POLICY community_tontine_mf_access_actor_partner_fence
  ON community_tontine_mf_access
  AS RESTRICTIVE
  FOR ALL
  USING (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
    AND actor_id = public.tpay_current_microfinance_actor_id()
  )
  WITH CHECK (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
    AND actor_id = public.tpay_current_microfinance_actor_id()
  );

COMMENT ON POLICY community_tontine_mf_access_actor_partner_fence ON community_tontine_mf_access IS
  'Restrictive organization, partner and authenticated staff actor fence for every microfinance access grant.';
