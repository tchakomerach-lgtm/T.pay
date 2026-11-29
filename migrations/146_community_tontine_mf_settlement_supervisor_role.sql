-- 146: align persisted microfinance roles with the domain capability matrix.
-- settlement_supervisor is required for independent maker/checker approval.
ALTER TABLE community_tontine_mf_access
  DROP CONSTRAINT IF EXISTS community_tontine_mf_access_role_check;

ALTER TABLE community_tontine_mf_access
  ADD CONSTRAINT community_tontine_mf_access_role_check
  CHECK (role IN (
    'portfolio_manager',
    'kyc_officer',
    'collection_supervisor',
    'settlement_officer',
    'settlement_supervisor',
    'reconciliation_officer',
    'risk_officer',
    'branch_manager'
  ));
