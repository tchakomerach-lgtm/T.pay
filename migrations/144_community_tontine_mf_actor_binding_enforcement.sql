-- Enforce staff-level attribution for every microfinance access grant.
-- Do not infer actor identity from the grantor, branch, or service account.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM community_tontine_mf_access
    WHERE actor_id IS NULL
  ) THEN
    RAISE EXCEPTION 'COMMUNITY_TONTINE_MF_ACTOR_REMEDIATION_REQUIRED';
  END IF;
END;
$$;

ALTER TABLE community_tontine_mf_access
  ALTER COLUMN actor_id SET NOT NULL;

COMMENT ON COLUMN community_tontine_mf_access.actor_id IS
  'Required authenticated staff principal bound to this exact partner, group, organization and role grant.';
