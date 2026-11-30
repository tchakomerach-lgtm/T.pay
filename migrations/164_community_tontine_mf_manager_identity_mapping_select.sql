-- 164: permit a live branch manager to inspect active Identity mappings for partner-agent revocation.
DROP POLICY IF EXISTS community_tontine_mf_access_identity_grants_select
  ON community_tontine_mf_access_identity_grants;

CREATE POLICY community_tontine_mf_access_identity_grants_select
  ON community_tontine_mf_access_identity_grants FOR SELECT
  USING (
    tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id()
    AND revoked_at IS NULL
    AND (
      (actor_id=public.tpay_current_microfinance_actor_id()
        AND valid_until>clock_timestamp())
      OR public.tpay_is_current_mf_branch_manager(
        organization_id,tontine_group_id,microfinance_id
      )
    )
  );

COMMENT ON POLICY community_tontine_mf_access_identity_grants_select
  ON community_tontine_mf_access_identity_grants IS
  'An agent reads only its own active Identity mapping; a current branch manager may inspect active mappings in its own tenant, organization, group and partner scope to revoke agent access.';
