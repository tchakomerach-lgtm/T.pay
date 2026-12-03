-- 148: enforce tenant/partner RLS and separate staff grantor from grant subject.
CREATE OR REPLACE FUNCTION public.tpay_current_microfinance_actor_id()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $function$
  SELECT NULLIF(current_setting('tpay.microfinance_actor_id', true), '')::uuid
$function$;

COMMENT ON FUNCTION public.tpay_current_microfinance_actor_id() IS
  'Returns the authenticated staff principal from transaction-local API context; never set this from a client-supplied target actor.';

ALTER TABLE community_tontine_mf_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_tontine_mf_access FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS community_tontine_mf_access_actor_partner_access ON community_tontine_mf_access;
DROP POLICY IF EXISTS community_tontine_mf_access_actor_partner_fence ON community_tontine_mf_access;
DROP POLICY IF EXISTS community_tontine_mf_access_actor_select ON community_tontine_mf_access;
DROP POLICY IF EXISTS community_tontine_mf_access_grant_insert ON community_tontine_mf_access;
DROP POLICY IF EXISTS community_tontine_mf_access_actor_update ON community_tontine_mf_access;
DROP POLICY IF EXISTS community_tontine_mf_access_actor_delete ON community_tontine_mf_access;
DROP POLICY IF EXISTS community_tontine_mf_access_tenant_partner_fence ON community_tontine_mf_access;

-- SELECT exposes only the authenticated staff member's own grant.
CREATE POLICY community_tontine_mf_access_actor_select
  ON community_tontine_mf_access FOR SELECT
  USING (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
    AND actor_id = public.tpay_current_microfinance_actor_id()
  );

-- Grant creation is attributed to the authenticated grantor, not the target actor.
CREATE POLICY community_tontine_mf_access_grant_insert
  ON community_tontine_mf_access FOR INSERT
  WITH CHECK (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
    AND granted_by = public.tpay_current_microfinance_actor_id()
  );

CREATE POLICY community_tontine_mf_access_actor_update
  ON community_tontine_mf_access FOR UPDATE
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

CREATE POLICY community_tontine_mf_access_actor_delete
  ON community_tontine_mf_access FOR DELETE
  USING (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
    AND actor_id = public.tpay_current_microfinance_actor_id()
  );

-- Restrictive fence applies regardless of future permissive policies.
CREATE POLICY community_tontine_mf_access_tenant_partner_fence
  ON community_tontine_mf_access AS RESTRICTIVE FOR ALL
  USING (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
  )
  WITH CHECK (
    organization_id = public.tpay_current_organization_id()
    AND microfinance_id = public.tpay_current_microfinance_id()
  );

COMMENT ON POLICY community_tontine_mf_access_tenant_partner_fence ON community_tontine_mf_access IS
  'Restrictive organization and partner fence; command-specific policies separately bind staff reads, grantors and grant subjects.';
