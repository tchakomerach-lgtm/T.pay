-- 159: bind invitation acceptance authority to the invitee's temporal Identity Core grant.
-- The grant is scoped to one active organization membership and expires no later than the invitation.
CREATE TABLE IF NOT EXISTS community_tontine_mf_invitation_permission_grants (
  invitation_id uuid PRIMARY KEY
    REFERENCES community_tontine_mf_invitations(id) ON DELETE RESTRICT,
  permission_grant_id uuid NOT NULL UNIQUE
    REFERENCES identity_permission_grants(id) ON DELETE RESTRICT,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  subject_id uuid NOT NULL REFERENCES identity_subjects(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL,
  valid_until timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (membership_id,tenant_id,organization_id)
    REFERENCES identity_organization_memberships(id,tenant_id,organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,organization_id)
    REFERENCES tpay_organization_tenants(tenant_id,organization_id) ON DELETE RESTRICT,
  CHECK (revoked_at IS NULL OR revoked_at>=created_at)
);
CREATE INDEX IF NOT EXISTS ix_community_tontine_mf_invitation_permission_active
  ON community_tontine_mf_invitation_permission_grants(tenant_id,organization_id,actor_id,valid_until)
  WHERE revoked_at IS NULL;

ALTER TABLE community_tontine_mf_invitation_permission_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_tontine_mf_invitation_permission_grants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS community_tontine_mf_invitation_permission_scope
  ON community_tontine_mf_invitation_permission_grants;
CREATE POLICY community_tontine_mf_invitation_permission_scope
  ON community_tontine_mf_invitation_permission_grants
  USING (tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id())
  WITH CHECK (tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id());

COMMENT ON TABLE community_tontine_mf_invitation_permission_grants IS
  'One-to-one link between a pending partner invitation and its short-lived Identity Core acceptance permission. Permission expiry is capped by invitation and membership expiry; acceptance or cancellation revokes it immediately.';
