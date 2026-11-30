-- 165: preserve RETURNING visibility when a branch manager revokes an Identity mapping.
DROP POLICY IF EXISTS community_tontine_mf_access_identity_grants_select
  ON community_tontine_mf_access_identity_grants;

CREATE POLICY community_tontine_mf_access_identity_grants_select
  ON community_tontine_mf_access_identity_grants FOR SELECT
  USING (
    tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id()
    AND (
      (actor_id=public.tpay_current_microfinance_actor_id()
        AND revoked_at IS NULL
        AND valid_until>clock_timestamp())
      OR public.tpay_is_current_mf_branch_manager(
        organization_id,tontine_group_id,microfinance_id
      )
    )
  );

COMMENT ON POLICY community_tontine_mf_access_identity_grants_select
  ON community_tontine_mf_access_identity_grants IS
  'Agents read only their own active Identity mapping. A live branch manager can inspect active and revoked mappings within its tenant, organization, group and partner scope, including RETURNING rows during revocation.';
