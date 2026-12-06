-- BTP-015 tranche 3: bind completion to the last presigned PUT expiry.
-- The server does not quarantine an object while a still-valid upload URL could
-- overwrite its bytes after inspection.
ALTER TABLE construction_client_media_upload_intents
  ADD COLUMN upload_url_expires_at timestamptz;

ALTER TABLE construction_client_media_upload_intents
  ADD CONSTRAINT construction_media_upload_url_expiry_bounded
  CHECK (upload_url_expires_at IS NULL OR upload_url_expires_at <= expires_at);

CREATE OR REPLACE FUNCTION enforce_construction_media_upload_url_expiry()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status='created' AND NEW.status='uploaded'
     AND (OLD.upload_url_expires_at IS NULL OR OLD.upload_url_expires_at > clock_timestamp()) THEN
    RAISE EXCEPTION 'BTP_MEDIA_UPLOAD_URL_STILL_VALID';
  END IF;
  IF NEW.upload_url_expires_at IS DISTINCT FROM OLD.upload_url_expires_at
     AND OLD.status <> 'created' THEN
    RAISE EXCEPTION 'BTP_MEDIA_UPLOAD_URL_EXPIRY_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_construction_media_upload_url_expiry
BEFORE UPDATE ON construction_client_media_upload_intents
FOR EACH ROW EXECUTE FUNCTION enforce_construction_media_upload_url_expiry();

COMMENT ON COLUMN construction_client_media_upload_intents.upload_url_expires_at IS
  'Expiry of the latest signed PUT URL. Server must wait until this timestamp before inspecting and quarantining uploaded bytes.';
