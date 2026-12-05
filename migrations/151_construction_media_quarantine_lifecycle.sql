-- BTP-015 tranche 1: uploaded objects enter quarantine after byte inspection.
-- Only a clean scanner result may promote quarantined -> verified.
DO $$
DECLARE c record;
BEGIN
 FOR c IN
   SELECT conname FROM pg_constraint
    WHERE conrelid='construction_client_media_upload_intents'::regclass
      AND contype='c'
      AND (
        pg_get_constraintdef(oid) ILIKE '%status%'
        OR pg_get_constraintdef(oid) ILIKE '%actual_mime_type%'
        OR pg_get_constraintdef(oid) ILIKE '%verified_at%'
      )
 LOOP
   EXECUTE format('ALTER TABLE construction_client_media_upload_intents DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;

ALTER TABLE construction_client_media_upload_intents
 ADD CONSTRAINT construction_media_upload_status_allowed
 CHECK (status IN ('created','uploaded','quarantined','verified','rejected','expired'));

ALTER TABLE construction_client_media_upload_intents
 ADD CONSTRAINT construction_media_upload_lifecycle_consistent
 CHECK (
   (status IN ('created','expired') AND actual_mime_type IS NULL AND actual_byte_size IS NULL AND sha256 IS NULL AND verified_at IS NULL)
   OR (status='uploaded' AND uploaded_at IS NOT NULL AND actual_mime_type IS NULL AND actual_byte_size IS NULL AND sha256 IS NULL AND verified_at IS NULL)
   OR (status='quarantined' AND uploaded_at IS NOT NULL AND actual_mime_type IS NOT NULL AND actual_byte_size IS NOT NULL AND sha256 IS NOT NULL AND verified_at IS NULL)
   OR (status='verified' AND uploaded_at IS NOT NULL AND actual_mime_type IS NOT NULL AND actual_byte_size IS NOT NULL AND sha256 IS NOT NULL AND verified_at IS NOT NULL)
   OR (status='rejected' AND rejection_code IS NOT NULL AND verified_at IS NULL)
 );

CREATE OR REPLACE FUNCTION enforce_construction_media_upload_transition()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
   IF NEW.id<>OLD.id OR NEW.tenant_id<>OLD.tenant_id OR NEW.organization_id<>OLD.organization_id
      OR NEW.project_id<>OLD.project_id OR NEW.private_object_key<>OLD.private_object_key
      OR NEW.requested_by<>OLD.requested_by OR NEW.idempotency_key<>OLD.idempotency_key
      OR NEW.declared_mime_type<>OLD.declared_mime_type OR NEW.declared_byte_size<>OLD.declared_byte_size
      OR NEW.media_type<>OLD.media_type THEN
     RAISE EXCEPTION 'BTP_MEDIA_UPLOAD_INTENT_IMMUTABLE_FIELDS';
   END IF;

   IF NEW.status='verified' AND OLD.status<>'verified'
      AND current_setting('tpay.media_verification_context',true) IS DISTINCT FROM 'server_verified' THEN
     RAISE EXCEPTION 'BTP_MEDIA_VERIFICATION_SERVER_ONLY';
   END IF;

   IF NEW.status<>OLD.status AND NOT (
     (OLD.status='created' AND NEW.status IN ('uploaded','rejected','expired')) OR
     (OLD.status='uploaded' AND NEW.status IN ('quarantined','rejected','expired')) OR
     (OLD.status='quarantined' AND NEW.status IN ('verified','rejected','expired'))
   ) THEN RAISE EXCEPTION 'BTP_MEDIA_UPLOAD_TRANSITION_INVALID'; END IF;

   IF OLD.status IN ('verified','rejected','expired') AND (
     NEW.status<>OLD.status OR
     NEW.actual_mime_type IS DISTINCT FROM OLD.actual_mime_type OR
     NEW.actual_byte_size IS DISTINCT FROM OLD.actual_byte_size OR
     NEW.sha256 IS DISTINCT FROM OLD.sha256 OR
     NEW.verified_at IS DISTINCT FROM OLD.verified_at OR
     NEW.uploaded_at IS DISTINCT FROM OLD.uploaded_at OR
     NEW.rejection_code IS DISTINCT FROM OLD.rejection_code
   ) THEN
     RAISE EXCEPTION 'BTP_MEDIA_UPLOAD_TERMINAL_STATE';
   END IF;
 END IF;
 NEW.updated_at=now();
 RETURN NEW;
END;
$$;

COMMENT ON COLUMN construction_client_media_upload_intents.status IS
 'created -> uploaded -> quarantined -> verified/rejected; verified requires server byte verification and a clean malware scan.';
