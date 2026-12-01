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


CREATE OR REPLACE FUNCTION public.community_tontine_mf_invitation_permission_grant_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_INVITATION_PERMISSION_GRANT_DELETE_FORBIDDEN';
  END IF;
  IF NEW.invitation_id IS DISTINCT FROM OLD.invitation_id
    OR NEW.permission_grant_id IS DISTINCT FROM OLD.permission_grant_id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.membership_id IS DISTINCT FROM OLD.membership_id
    OR NEW.subject_id IS DISTINCT FROM OLD.subject_id
    OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
    OR NEW.valid_until IS DISTINCT FROM OLD.valid_until
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_INVITATION_PERMISSION_GRANT_IDENTITY_IMMUTABLE';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_INVITATION_PERMISSION_GRANT_REVOCATION_IMMUTABLE';
  END IF;
  IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_INVITATION_PERMISSION_GRANT_UPDATE_DENIED';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS community_tontine_mf_invitation_permission_grant_guard
  ON community_tontine_mf_invitation_permission_grants;
CREATE TRIGGER community_tontine_mf_invitation_permission_grant_guard
BEFORE UPDATE OR DELETE ON community_tontine_mf_invitation_permission_grants
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_invitation_permission_grant_guard();


CREATE OR REPLACE FUNCTION public.community_tontine_mf_invitation_permission_identity_grant_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.domain_code='community_tontine' AND OLD.permission='community.tontine.invitation.accept' THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_IDENTITY_PERMISSION_GRANT_DELETE_FORBIDDEN';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.domain_code='community_tontine' AND OLD.permission='community.tontine.invitation.accept' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.membership_id IS DISTINCT FROM OLD.membership_id
      OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
      OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
      OR NEW.domain_code IS DISTINCT FROM OLD.domain_code
      OR NEW.permission IS DISTINCT FROM OLD.permission
      OR NEW.valid_from IS DISTINCT FROM OLD.valid_from
      OR NEW.valid_until IS DISTINCT FROM OLD.valid_until
      OR NEW.granted_by_subject_id IS DISTINCT FROM OLD.granted_by_subject_id
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_IDENTITY_PERMISSION_GRANT_IMMUTABLE';
    END IF;
    IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_IDENTITY_PERMISSION_GRANT_REVOCATION_IMMUTABLE';
    END IF;
    IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NULL THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_IDENTITY_PERMISSION_GRANT_UPDATE_DENIED';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS community_tontine_mf_invitation_permission_identity_grant_guard
  ON identity_permission_grants;
CREATE TRIGGER community_tontine_mf_invitation_permission_identity_grant_guard
BEFORE UPDATE OR DELETE ON identity_permission_grants
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_invitation_permission_identity_grant_guard();

COMMENT ON TABLE community_tontine_mf_invitation_permission_grants IS
  'One-to-one link between a pending partner invitation and its short-lived Identity Core acceptance permission. Permission expiry is capped by invitation and membership expiry; acceptance or cancellation revokes it immediately.';
