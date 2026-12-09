-- BTP-013 hardening: verified state is a server-only transition.
-- The API must set this transaction-local capability only after inspecting the
-- actual private object bytes. It is not a client-provided request field.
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
     (OLD.status='uploaded' AND NEW.status IN ('verified','rejected','expired'))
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

COMMENT ON FUNCTION enforce_construction_media_upload_transition() IS
 'Requires a transaction-local server verification capability before moving an upload intent to verified; verified evidence is immutable.';
