-- 149: durable partner staff invitations with explicit actor consent and one-time token digests.
CREATE TABLE IF NOT EXISTS community_tontine_mf_invitations (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  tontine_group_id uuid NOT NULL,
  microfinance_id uuid NOT NULL,
  invited_actor_id uuid NOT NULL,
  invited_role text NOT NULL CHECK (invited_role IN (
    'portfolio_manager','kyc_officer','collection_supervisor','settlement_officer',
    'settlement_supervisor','reconciliation_officer','risk_officer'
  )),
  token_hash bytea NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  invited_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  consent_version text,
  consent_ip_hash text,
  CONSTRAINT community_tontine_mf_invitation_expiry CHECK (expires_at > created_at),
  CONSTRAINT community_tontine_mf_invitation_acceptance CHECK (
    (status = 'accepted' AND accepted_at IS NOT NULL AND consent_version IS NOT NULL)
    OR (status <> 'accepted' AND accepted_at IS NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_community_tontine_mf_invitation_pending
  ON community_tontine_mf_invitations
  (organization_id,tontine_group_id,microfinance_id,invited_actor_id,invited_role)
  WHERE status='pending';
CREATE INDEX IF NOT EXISTS ix_community_tontine_mf_invitation_actor
  ON community_tontine_mf_invitations
  (organization_id,invited_actor_id,status,expires_at);

ALTER TABLE community_tontine_mf_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_tontine_mf_invitations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS community_tontine_mf_invitation_actor_select ON community_tontine_mf_invitations;
DROP POLICY IF EXISTS community_tontine_mf_invitation_manager_insert ON community_tontine_mf_invitations;
DROP POLICY IF EXISTS community_tontine_mf_invitation_actor_update ON community_tontine_mf_invitations;
DROP POLICY IF EXISTS community_tontine_mf_invitation_partner_fence ON community_tontine_mf_invitations;
CREATE POLICY community_tontine_mf_invitation_actor_select
  ON community_tontine_mf_invitations FOR SELECT
  USING (organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id()
    AND invited_actor_id=public.tpay_current_microfinance_actor_id());
CREATE POLICY community_tontine_mf_invitation_manager_insert
  ON community_tontine_mf_invitations FOR INSERT
  WITH CHECK (organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id()
    AND invited_by=public.tpay_current_microfinance_actor_id());
CREATE POLICY community_tontine_mf_invitation_actor_update
  ON community_tontine_mf_invitations FOR UPDATE
  USING (organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id()
    AND invited_actor_id=public.tpay_current_microfinance_actor_id()
    AND status='pending')
  WITH CHECK (organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id()
    AND invited_actor_id=public.tpay_current_microfinance_actor_id());
CREATE POLICY community_tontine_mf_invitation_partner_fence
  ON community_tontine_mf_invitations AS RESTRICTIVE FOR ALL
  USING (organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id())
  WITH CHECK (organization_id=public.tpay_current_organization_id()
    AND microfinance_id=public.tpay_current_microfinance_id());

-- Revocation is a narrowly scoped SECURITY DEFINER operation. The function checks
-- the caller's live branch_manager grant in the same tenant/partner/group before mutation.
CREATE OR REPLACE FUNCTION public.tpay_revoke_community_tontine_mf_staff_access(
  p_organization_id uuid, p_group_id uuid, p_microfinance_id uuid,
  p_access_id uuid, p_actor_id uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE v_manager boolean;
BEGIN
  IF p_organization_id IS DISTINCT FROM public.tpay_current_organization_id()
     OR p_microfinance_id IS DISTINCT FROM public.tpay_current_microfinance_id()
     OR p_actor_id IS DISTINCT FROM public.tpay_current_microfinance_actor_id() THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_SCOPE_DENIED';
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.community_tontine_mf_access a
    WHERE a.organization_id=p_organization_id AND a.tontine_group_id=p_group_id
      AND a.microfinance_id=p_microfinance_id AND a.actor_id=p_actor_id
      AND a.role='branch_manager' AND a.status='active'
      AND (a.expires_at IS NULL OR a.expires_at>now())
    FOR SHARE
  ) INTO v_manager;
  IF NOT v_manager THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED'; END IF;
  UPDATE public.community_tontine_mf_access
    SET status='revoked',access_version=access_version+1,last_modified_at=now()
    WHERE id=p_access_id AND organization_id=p_organization_id
      AND tontine_group_id=p_group_id AND microfinance_id=p_microfinance_id
      AND actor_id<>p_actor_id AND status IN ('active','invited');
  RETURN FOUND;
END
$function$;
REVOKE ALL ON FUNCTION public.tpay_revoke_community_tontine_mf_staff_access(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC;
