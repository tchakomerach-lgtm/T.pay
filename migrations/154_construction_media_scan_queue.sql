-- BTP-015 tranche 4: queue both completed uploads and legacy quarantined objects.
-- Inspection and antivirus I/O run in the worker, never inside the client HTTP request.
CREATE INDEX idx_construction_media_scan_queue
  ON construction_client_media_upload_intents(tenant_id,organization_id,(COALESCE(scan_lease_expires_at,updated_at)),created_at,id)
  WHERE status IN ('uploaded','quarantined') AND scan_attempts < 10;

COMMENT ON INDEX idx_construction_media_scan_queue IS
  'Worker queue for completed private uploads and quarantined retries; claims use FOR UPDATE SKIP LOCKED.';
