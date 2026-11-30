-- Agent access grants are short-lived, scoped to one accepted invitation and revoked with the partner access.
CREATE TABLE community_tontine_mf_access_identity_grants (
  access_id uuid NOT NULL UNIQUE REFERENCES community_tontine_mf_access(id) ON DELETE RESTRICT,
  permission_grant_id uuid NOT NULL UNIQUE REFERENCES identity_permission_grants(id) ON DELETE RESTRICT,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  tontine_group_id uuid NOT NULL,
  microfinance_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  subject_id uuid NOT NULL REFERENCES identity_subjects(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL,
  permission text NOT NULL CHECK (permission='community.tontine.read'),
  valid_until timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(access_id,permission),
  FOREIGN KEY (membership_id,tenant_id,organization_id)
    REFERENCES identity_organization_memberships(id,tenant_id,organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,organization_id)
    REFERENCES tpay_organization_tenants(tenant_id,organization_id) ON DELETE RESTRICT,
  CHECK (revoked_at IS NULL OR revoked_at>=created_at),
  CHECK (valid_until>created_at)
);
CREATE INDEX ix_community_tontine_mf_access_identity_grants_subject
  ON community_tontine_mf_access_identity_grants(tenant_id,organization_id,subject_id,valid_until)
  WHERE revoked_at IS NULL;

ALTER TABLE community_tontine_mf_access_identity_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_tontine_mf_access_identity_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY community_tontine_mf_access_identity_grants_select
  ON community_tontine_mf_access_identity_grants FOR SELECT
  USING (
    tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id()
    AND revoked_at IS NULL AND valid_until>clock_timestamp()
    AND (
      actor_id=public.tpay_current_microfinance_actor_id()
      OR public.tpay_is_current_mf_branch_manager(organization_id,tontine_group_id,microfinance_id)
    )
  );
CREATE POLICY community_tontine_mf_access_identity_grants_insert
  ON community_tontine_mf_access_identity_grants FOR INSERT
  WITH CHECK (
    tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id()
    AND actor_id=public.tpay_current_microfinance_actor_id()
    AND revoked_at IS NULL AND valid_until>clock_timestamp()
    AND EXISTS (
      SELECT 1 FROM community_tontine_mf_access a
      WHERE a.id=community_tontine_mf_access_identity_grants.access_id
        AND a.organization_id=community_tontine_mf_access_identity_grants.organization_id
        AND a.tontine_group_id=community_tontine_mf_access_identity_grants.tontine_group_id
        AND a.microfinance_id=community_tontine_mf_access_identity_grants.microfinance_id
        AND a.actor_id=community_tontine_mf_access_identity_grants.actor_id
        AND a.status='active'
        AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())
    )
  );
CREATE POLICY community_tontine_mf_access_identity_grants_revoke
  ON community_tontine_mf_access_identity_grants FOR UPDATE
  USING (
    tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id()
    AND public.tpay_is_current_mf_branch_manager(organization_id,tontine_group_id,microfinance_id)
    AND revoked_at IS NULL
  )
  WITH CHECK (
    tenant_id=public.tpay_current_tenant_id()
    AND organization_id=public.tpay_current_organization_id()
    AND public.tpay_is_current_mf_branch_manager(organization_id,tontine_group_id,microfinance_id)
    AND revoked_at IS NOT NULL
  );

CREATE OR REPLACE FUNCTION public.community_tontine_mf_access_identity_grant_guard()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ACCESS_IDENTITY_GRANT_DELETE_FORBIDDEN';
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.permission<>'community.tontine.read' OR NEW.valid_until<=clock_timestamp()
      OR NOT EXISTS (
        SELECT 1
          FROM public.identity_permission_grants g
          JOIN public.identity_organization_memberships m
            ON m.id=g.membership_id AND m.subject_id=NEW.subject_id
           AND m.tenant_id=NEW.tenant_id AND m.organization_id=NEW.organization_id
          JOIN public.identity_tenant_memberships tm
            ON tm.id=m.tenant_membership_id AND tm.subject_id=m.subject_id AND tm.tenant_id=m.tenant_id
          JOIN public.identity_actor_links l
            ON l.subject_id=m.subject_id AND l.tenant_id=m.tenant_id
           AND l.organization_id=m.organization_id AND l.actor_id=NEW.actor_id
           AND l.domain_code='community_tontine' AND l.status='active'
          JOIN public.community_tontine_mf_access a
            ON a.id=NEW.access_id AND a.organization_id=NEW.organization_id
           AND a.tontine_group_id=NEW.tontine_group_id AND a.microfinance_id=NEW.microfinance_id
           AND a.actor_id=NEW.actor_id AND a.status='active'
         WHERE g.id=NEW.permission_grant_id AND g.membership_id=NEW.membership_id
           AND g.tenant_id=NEW.tenant_id AND g.organization_id=NEW.organization_id
           AND g.domain_code='community_tontine' AND g.permission=NEW.permission
           AND g.valid_until=NEW.valid_until AND g.valid_from<=clock_timestamp() AND g.revoked_at IS NULL
           AND m.status='active' AND m.revoked_at IS NULL
           AND (m.valid_until IS NULL OR m.valid_until>=NEW.valid_until)
           AND tm.status='active' AND tm.revoked_at IS NULL
           AND (tm.valid_until IS NULL OR tm.valid_until>=NEW.valid_until)
           AND (a.expires_at IS NULL OR a.expires_at>=NEW.valid_until)
      ) THEN
      RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ACCESS_IDENTITY_GRANT_SCOPE_INVALID';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.access_id IS DISTINCT FROM OLD.access_id
    OR NEW.permission_grant_id IS DISTINCT FROM OLD.permission_grant_id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.tontine_group_id IS DISTINCT FROM OLD.tontine_group_id
    OR NEW.microfinance_id IS DISTINCT FROM OLD.microfinance_id
    OR NEW.membership_id IS DISTINCT FROM OLD.membership_id
    OR NEW.subject_id IS DISTINCT FROM OLD.subject_id
    OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
    OR NEW.permission IS DISTINCT FROM OLD.permission
    OR NEW.valid_until IS DISTINCT FROM OLD.valid_until
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ACCESS_IDENTITY_GRANT_IMMUTABLE';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ACCESS_IDENTITY_GRANT_REVOCATION_IMMUTABLE';
  END IF;
  IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ACCESS_IDENTITY_GRANT_UPDATE_DENIED';
  END IF;
  RETURN NEW;
END $function$;
CREATE TRIGGER community_tontine_mf_access_identity_grant_guard
BEFORE INSERT OR UPDATE OR DELETE ON community_tontine_mf_access_identity_grants
FOR EACH ROW EXECUTE FUNCTION public.community_tontine_mf_access_identity_grant_guard();

CREATE OR REPLACE FUNCTION public.tpay_accept_community_tontine_mf_invitation(
  p_organization_id uuid, p_microfinance_id uuid, p_invitation_id uuid,
  p_actor_id uuid, p_token_hash bytea, p_consent_version text
) RETURNS TABLE(invitation_id uuid, access_id uuid, granted_role text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_inv public.community_tontine_mf_invitations%ROWTYPE;
  v_access_id uuid;
  v_membership_id uuid;
  v_subject_id uuid;
  v_invited_actor_id uuid;
  v_inviter_subject_id uuid;
  v_tenant_id text;
  v_valid_from timestamptz;
  v_valid_until timestamptz;
  v_accept_grant_id uuid;
  v_read_grant_id uuid;
BEGIN
  IF p_organization_id IS DISTINCT FROM public.tpay_current_organization_id()
     OR p_microfinance_id IS DISTINCT FROM public.tpay_current_microfinance_id()
     OR p_actor_id IS DISTINCT FROM public.tpay_current_microfinance_actor_id() THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_SCOPE_DENIED';
  END IF;
  SELECT * INTO v_inv FROM public.community_tontine_mf_invitations i
   WHERE i.id=p_invitation_id AND i.organization_id=p_organization_id
     AND i.microfinance_id=p_microfinance_id AND i.invited_actor_id=p_actor_id
     AND i.token_hash=p_token_hash AND i.status='pending' AND i.expires_at>clock_timestamp()
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_INVITATION_INVALID_OR_EXPIRED'; END IF;

  SELECT g.membership_id,g.subject_id,g.actor_id,g.tenant_id,g.permission_grant_id
    INTO v_membership_id,v_subject_id,v_invited_actor_id,v_tenant_id,v_accept_grant_id
    FROM public.community_tontine_mf_invitation_permission_grants g
   WHERE g.invitation_id=v_inv.id AND g.organization_id=p_organization_id
     AND g.revoked_at IS NULL AND g.valid_until>clock_timestamp()
   FOR UPDATE;
  IF v_membership_id IS NULL OR v_invited_actor_id IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_INVITATION_IDENTITY_GRANT_REQUIRED';
  END IF;

  SELECT l.subject_id INTO v_inviter_subject_id
    FROM public.identity_actor_links l
   WHERE l.actor_id=v_inv.invited_by AND l.tenant_id=v_tenant_id
     AND l.organization_id=p_organization_id AND l.domain_code='community_tontine'
     AND l.status='active'
   FOR SHARE;
  IF v_inviter_subject_id IS NULL THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_INVITER_IDENTITY_REQUIRED';
  END IF;

  SELECT GREATEST(m.valid_from,tm.valid_from,clock_timestamp()),
         LEAST(COALESCE(m.valid_until,'infinity'::timestamptz),
               COALESCE(tm.valid_until,'infinity'::timestamptz),v_inv.expires_at)
    INTO v_valid_from,v_valid_until
    FROM public.identity_organization_memberships m
    JOIN public.identity_tenant_memberships tm
      ON tm.id=m.tenant_membership_id AND tm.subject_id=m.subject_id AND tm.tenant_id=m.tenant_id
   WHERE m.id=v_membership_id AND m.subject_id=v_subject_id
     AND m.tenant_id=v_tenant_id AND m.organization_id=p_organization_id
     AND m.status='active' AND m.revoked_at IS NULL
     AND tm.status='active' AND tm.revoked_at IS NULL
     AND m.valid_from<=clock_timestamp() AND (m.valid_until IS NULL OR m.valid_until>clock_timestamp())
     AND tm.valid_from<=clock_timestamp() AND (tm.valid_until IS NULL OR tm.valid_until>clock_timestamp());
  IF v_valid_from IS NULL OR v_valid_until IS NULL OR v_valid_until<=v_valid_from THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ACCESS_PERMISSION_WINDOW_INVALID';
  END IF;

  UPDATE public.identity_permission_grants
     SET revoked_at=clock_timestamp()
   WHERE id=v_accept_grant_id AND tenant_id=v_tenant_id
     AND organization_id=p_organization_id AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ACCEPT_PERMISSION_REVOCATION_FAILED'; END IF;
  UPDATE public.community_tontine_mf_invitation_permission_grants AS invitation_grant
     SET revoked_at=clock_timestamp()
   WHERE invitation_grant.invitation_id=v_inv.id AND invitation_grant.revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_INVITATION_GRANT_REVOCATION_FAILED'; END IF;

  UPDATE public.community_tontine_mf_invitations
    SET status='accepted',accepted_at=clock_timestamp(),consent_version=p_consent_version
    WHERE id=v_inv.id;
  INSERT INTO public.community_tontine_mf_access
    (id,organization_id,tontine_group_id,microfinance_id,role,status,granted_by,created_at,expires_at,actor_id,source_invitation_id)
  VALUES (gen_random_uuid(),v_inv.organization_id,v_inv.tontine_group_id,v_inv.microfinance_id,
    v_inv.invited_role,'active',v_inv.invited_by,clock_timestamp(),v_valid_until,v_inv.invited_actor_id,v_inv.id)
  RETURNING id INTO v_access_id;

  v_read_grant_id:=gen_random_uuid();
  INSERT INTO public.identity_permission_grants
    (id,membership_id,tenant_id,organization_id,domain_code,permission,valid_from,valid_until,granted_by_subject_id)
  VALUES (v_read_grant_id,v_membership_id,v_tenant_id,p_organization_id,'community_tontine',
    'community.tontine.read',v_valid_from,v_valid_until,v_inviter_subject_id);
  INSERT INTO public.community_tontine_mf_access_identity_grants
    (access_id,permission_grant_id,tenant_id,organization_id,tontine_group_id,microfinance_id,
     membership_id,subject_id,actor_id,permission,valid_until)
  VALUES (v_access_id,v_read_grant_id,v_tenant_id,p_organization_id,v_inv.tontine_group_id,
    v_inv.microfinance_id,v_membership_id,v_subject_id,v_invited_actor_id,'community.tontine.read',v_valid_until);

  INSERT INTO public.identity_audit
    (tenant_id,organization_id,subject_id,actor_id,action,reason_code,correlation_id,occurred_at)
  VALUES (v_tenant_id,p_organization_id,v_subject_id,v_invited_actor_id,'permission_revoked',
    'community_tontine_mf_invitation_acceptance_consumed',v_inv.id,clock_timestamp());
  INSERT INTO public.identity_audit
    (tenant_id,organization_id,subject_id,actor_id,action,reason_code,correlation_id,occurred_at)
  VALUES (v_tenant_id,p_organization_id,v_subject_id,v_invited_actor_id,'permission_granted',
    'community_tontine_mf_agent_access_accepted',v_inv.id,clock_timestamp());

  RETURN QUERY SELECT v_inv.id,v_access_id,v_inv.invited_role;
END
$function$;
REVOKE ALL ON FUNCTION public.tpay_accept_community_tontine_mf_invitation(uuid,uuid,uuid,uuid,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tpay_accept_community_tontine_mf_invitation(uuid,uuid,uuid,uuid,bytea,text) TO PUBLIC;
