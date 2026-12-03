-- 147: allow multiple authenticated staff actors to hold the same partner role.
-- The actor is part of the grant identity; partner-level uniqueness alone blocked staffing.
DROP INDEX IF EXISTS uq_community_tontine_mf_access;

CREATE UNIQUE INDEX uq_community_tontine_mf_access
  ON community_tontine_mf_access
    (organization_id,tontine_group_id,microfinance_id,actor_id,role)
  WHERE status IN ('invited','active');
