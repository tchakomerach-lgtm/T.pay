-- Audit successful reviewer access to private evidence without recording object references or contents.
ALTER TABLE community_tontine_mf_partner_onboarding_audit
  DROP CONSTRAINT IF EXISTS community_tontine_mf_partner_onboarding_audit_action_check;

ALTER TABLE community_tontine_mf_partner_onboarding_audit
  ADD CONSTRAINT community_tontine_mf_partner_onboarding_audit_action_check
  CHECK (action IN (
    'CREATED','DOCUMENT_ADDED','DOCUMENT_REVIEWED','DOCUMENT_VIEWED',
    'SUBMITTED','REVIEW_STARTED','APPROVED','REJECTED','SUSPENDED','REVOKED'
  ));
