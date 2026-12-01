-- 160: fence invitation-to-Identity grant metadata by the authenticated partner and actor.
-- Organization-only RLS is insufficient here: two MF partners can share an organization.
-- Invitees may see/revoke only their own temporary grant; branch managers may manage
-- grants only for their own active partner scope.
DROP POLICY IF EXISTS community_tontine_mf_invitation_permission_scope
  ON community_tontine_mf_invitation_permission_grants;

CREATE POLICY community_tontine_mf_invitation_permission_partner_actor_scope
  ON community_tontine_mf_invitation_permission_grants
  FOR ALL
  USING (
    tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id()
    AND EXISTS (
      SELECT 1
      FROM public.community_tontine_mf_invitations i
      WHERE i.id=community_tontine_mf_invitation_permission_grants.invitation_id
        AND i.organization_id=community_tontine_mf_invitation_permission_grants.organization_id
        AND i.microfinance_id=public.tpay_current_microfinance_id()
        AND (
          i.invited_actor_id=public.tpay_current_microfinance_actor_id()
          OR public.tpay_is_current_mf_branch_manager(i.organization_id,i.tontine_group_id,i.microfinance_id)
        )
    )
  )
  WITH CHECK (
    tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id()
    AND EXISTS (
      SELECT 1
      FROM public.community_tontine_mf_invitations i
      WHERE i.id=community_tontine_mf_invitation_permission_grants.invitation_id
        AND i.organization_id=community_tontine_mf_invitation_permission_grants.organization_id
        AND i.microfinance_id=public.tpay_current_microfinance_id()
        AND (
          i.invited_actor_id=public.tpay_current_microfinance_actor_id()
          OR public.tpay_is_current_mf_branch_manager(i.organization_id,i.tontine_group_id,i.microfinance_id)
        )
    )
  );

COMMENT ON POLICY community_tontine_mf_invitation_permission_partner_actor_scope
  ON community_tontine_mf_invitation_permission_grants IS
  'Restricts temporary invitation permission metadata to the invited actor or an active branch manager in the same partner scope; tenant and organization fences remain mandatory.';
