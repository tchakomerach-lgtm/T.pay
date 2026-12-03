-- 150: permit narrowly scoped manager revocation under FORCE RLS.
CREATE OR REPLACE FUNCTION public.tpay_is_current_mf_branch_manager(
  p_organization_id uuid, p_group_id uuid, p_microfinance_id uuid
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.community_tontine_mf_access a
    WHERE a.organization_id=p_organization_id AND a.tontine_group_id=p_group_id
      AND a.microfinance_id=p_microfinance_id
      AND a.actor_id=public.tpay_current_microfinance_actor_id()
      AND a.role='branch_manager' AND a.status='active'
      AND (a.expires_at IS NULL OR a.expires_at>now())
  )
$function$;
REVOKE ALL ON FUNCTION public.tpay_is_current_mf_branch_manager(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tpay_is_current_mf_branch_manager(uuid,uuid,uuid) TO PUBLIC;

DROP POLICY IF EXISTS community_tontine_mf_access_manager_revoke ON community_tontine_mf_access;
CREATE POLICY community_tontine_mf_access_manager_revoke
  ON community_tontine_mf_access FOR UPDATE
  USING (
    organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id()
    AND public.tpay_is_current_mf_branch_manager(organization_id,tontine_group_id,microfinance_id)
  )
  WITH CHECK (
    organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id()
    AND status='revoked'
  );
