-- 154: expose only partner-local staff grants and pending invitations to branch managers.
-- PostgreSQL UPDATE also applies SELECT policies when locating target rows.
DROP POLICY IF EXISTS community_tontine_mf_access_branch_manager_select ON community_tontine_mf_access;
CREATE POLICY community_tontine_mf_access_branch_manager_select
  ON community_tontine_mf_access FOR SELECT
  USING (
    organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id()
    AND public.tpay_is_current_mf_branch_manager(organization_id,tontine_group_id,microfinance_id)
  );

DROP POLICY IF EXISTS community_tontine_mf_invitation_branch_manager_select ON community_tontine_mf_invitations;
CREATE POLICY community_tontine_mf_invitation_branch_manager_select
  ON community_tontine_mf_invitations FOR SELECT
  USING (
    organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id()
    AND public.tpay_is_current_mf_branch_manager(organization_id,tontine_group_id,microfinance_id)
  );
