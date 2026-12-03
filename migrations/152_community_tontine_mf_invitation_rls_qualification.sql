-- 152: qualify outer-row references in the invitation acceptance RLS predicate.
DROP POLICY IF EXISTS community_tontine_mf_access_invitation_accept ON community_tontine_mf_access;
CREATE POLICY community_tontine_mf_access_invitation_accept
  ON community_tontine_mf_access FOR INSERT
  WITH CHECK (
    community_tontine_mf_access.organization_id=public.tpay_current_organization_id()
    AND community_tontine_mf_access.microfinance_id=public.tpay_current_microfinance_id()
    AND community_tontine_mf_access.actor_id=public.tpay_current_microfinance_actor_id()
    AND community_tontine_mf_access.source_invitation_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.community_tontine_mf_invitations i
      WHERE i.id=community_tontine_mf_access.source_invitation_id
        AND i.organization_id=community_tontine_mf_access.organization_id
        AND i.microfinance_id=community_tontine_mf_access.microfinance_id
        AND i.invited_actor_id=community_tontine_mf_access.actor_id
        AND i.invited_by=community_tontine_mf_access.granted_by
        AND i.status='accepted'
    )
  );
ALTER TABLE community_tontine_mf_invitations
  DROP CONSTRAINT IF EXISTS community_tontine_mf_invitation_token_digest_length;
ALTER TABLE community_tontine_mf_invitations
  ADD CONSTRAINT community_tontine_mf_invitation_token_digest_length
  CHECK (octet_length(token_hash)=32);
