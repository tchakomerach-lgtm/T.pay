-- 151: atomic invitation consent, staff grant creation, and manager cancellation.
ALTER TABLE community_tontine_mf_access
  ADD COLUMN IF NOT EXISTS source_invitation_id uuid
  REFERENCES community_tontine_mf_invitations(id);

DROP POLICY IF EXISTS community_tontine_mf_access_invitation_accept ON community_tontine_mf_access;
CREATE POLICY community_tontine_mf_access_invitation_accept
  ON community_tontine_mf_access FOR INSERT
  WITH CHECK (
    organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id()
    AND actor_id=public.tpay_current_microfinance_actor_id()
    AND source_invitation_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.community_tontine_mf_invitations i
      WHERE i.id=source_invitation_id AND i.organization_id=organization_id
        AND i.microfinance_id=microfinance_id AND i.invited_actor_id=actor_id
        AND i.invited_by=granted_by AND i.status='accepted'
    )
  );

DROP POLICY IF EXISTS community_tontine_mf_invitation_manager_revoke ON community_tontine_mf_invitations;
CREATE POLICY community_tontine_mf_invitation_manager_revoke
  ON community_tontine_mf_invitations FOR UPDATE
  USING (
    organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id()
    AND public.tpay_is_current_mf_branch_manager(organization_id,tontine_group_id,microfinance_id)
    AND status='pending'
  )
  WITH CHECK (
    organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id()
    AND status='revoked'
  );

CREATE OR REPLACE FUNCTION public.tpay_accept_community_tontine_mf_invitation(
  p_organization_id uuid, p_microfinance_id uuid, p_invitation_id uuid,
  p_actor_id uuid, p_token_hash bytea, p_consent_version text
) RETURNS TABLE(invitation_id uuid, access_id uuid, granted_role text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE v_inv public.community_tontine_mf_invitations%ROWTYPE;
BEGIN
  IF p_organization_id IS DISTINCT FROM public.tpay_current_organization_id()
     OR p_microfinance_id IS DISTINCT FROM public.tpay_current_microfinance_id()
     OR p_actor_id IS DISTINCT FROM public.tpay_current_microfinance_actor_id() THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_SCOPE_DENIED';
  END IF;
  SELECT * INTO v_inv FROM public.community_tontine_mf_invitations i
   WHERE i.id=p_invitation_id AND i.organization_id=p_organization_id
     AND i.microfinance_id=p_microfinance_id AND i.invited_actor_id=p_actor_id
     AND i.token_hash=p_token_hash AND i.status='pending' AND i.expires_at>now()
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_INVITATION_INVALID_OR_EXPIRED'; END IF;
  UPDATE public.community_tontine_mf_invitations
    SET status='accepted',accepted_at=now(),consent_version=p_consent_version
    WHERE id=v_inv.id;
  INSERT INTO public.community_tontine_mf_access
    (id,organization_id,tontine_group_id,microfinance_id,role,status,granted_by,created_at,expires_at,actor_id,source_invitation_id)
  VALUES (gen_random_uuid(),v_inv.organization_id,v_inv.tontine_group_id,v_inv.microfinance_id,
    v_inv.invited_role,'active',v_inv.invited_by,now(),v_inv.expires_at,v_inv.invited_actor_id,v_inv.id);
  RETURN QUERY SELECT v_inv.id,
    (SELECT a.id FROM public.community_tontine_mf_access a WHERE a.source_invitation_id=v_inv.id),
    v_inv.invited_role;
END
$function$;
REVOKE ALL ON FUNCTION public.tpay_accept_community_tontine_mf_invitation(uuid,uuid,uuid,uuid,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tpay_accept_community_tontine_mf_invitation(uuid,uuid,uuid,uuid,bytea,text) TO PUBLIC;
