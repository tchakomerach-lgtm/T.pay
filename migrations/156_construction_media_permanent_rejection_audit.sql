-- BTP-015 tranche 6: distinguish permanent content failures from retryable infrastructure errors.
ALTER TABLE construction_client_media_scan_audit
  DROP CONSTRAINT construction_client_media_scan_audit_event_type_check;
ALTER TABLE construction_client_media_scan_audit
  DROP CONSTRAINT construction_client_media_scan_audit_check;

ALTER TABLE construction_client_media_scan_audit
  ADD CONSTRAINT construction_client_media_scan_audit_event_type_check
  CHECK (event_type IN ('claimed','clean','infected','failed','lease_expired','invalid'));

ALTER TABLE construction_client_media_scan_audit
  ADD CONSTRAINT construction_client_media_scan_audit_event_shape_check
  CHECK (
    (event_type='claimed' AND lease_token_hash IS NOT NULL AND error_code IS NULL)
    OR
    (event_type IN ('clean','infected')
      AND lease_token_hash IS NOT NULL
      AND object_sha256 IS NOT NULL
      AND object_byte_size IS NOT NULL
      AND detected_mime_type IS NOT NULL
      AND scanner_engine IS NOT NULL)
    OR
    (event_type IN ('failed','lease_expired') AND error_code IS NOT NULL)
    OR
    (event_type='invalid' AND lease_token_hash IS NOT NULL AND error_code IS NOT NULL)
  );

COMMENT ON CONSTRAINT construction_client_media_scan_audit_event_shape_check
  ON construction_client_media_scan_audit IS
  'Invalid media are terminally rejected with the active lease token hash and a stable server error code; infrastructure failures remain retryable.';
