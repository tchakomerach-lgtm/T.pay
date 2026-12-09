-- BTP-015 tranche 5: bind every client-visible media publication to verified bytes.
-- Legacy media rows without a server verification record are hidden until revalidated.
ALTER TABLE construction_client_media_publications
  ADD COLUMN upload_intent_id uuid;

UPDATE construction_client_media_publications
   SET status='quarantined', published_by=NULL, published_at=NULL
 WHERE upload_intent_id IS NULL
   AND status IN ('pending_review','published','withdrawn');

ALTER TABLE construction_client_media_publications
  ADD CONSTRAINT construction_client_media_upload_intent_fk
  FOREIGN KEY (tenant_id,organization_id,upload_intent_id)
  REFERENCES construction_client_media_upload_intents(tenant_id,organization_id,id)
  ON DELETE RESTRICT;

ALTER TABLE construction_client_media_publications
  ADD CONSTRAINT construction_client_media_published_requires_upload
  CHECK (status <> 'published' OR upload_intent_id IS NOT NULL);

CREATE UNIQUE INDEX idx_construction_client_media_upload_intent
  ON construction_client_media_publications(tenant_id,organization_id,upload_intent_id)
  WHERE upload_intent_id IS NOT NULL;

CREATE OR REPLACE FUNCTION enforce_construction_client_media_publication()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source construction_client_media_upload_intents%ROWTYPE;
DECLARE progress construction_client_progress_publications%ROWTYPE;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status <> 'pending_review' OR NEW.upload_intent_id IS NULL THEN
      RAISE EXCEPTION 'BTP_MEDIA_PUBLICATION_INSERT_MUST_BE_PENDING';
    END IF;
  ELSE
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
       OR NEW.project_id IS DISTINCT FROM OLD.project_id
       OR NEW.progress_publication_id IS DISTINCT FROM OLD.progress_publication_id
       OR NEW.media_type IS DISTINCT FROM OLD.media_type
       OR NEW.private_object_key IS DISTINCT FROM OLD.private_object_key
       OR NEW.detected_mime_type IS DISTINCT FROM OLD.detected_mime_type
       OR NEW.byte_size IS DISTINCT FROM OLD.byte_size
       OR NEW.sha256 IS DISTINCT FROM OLD.sha256
       OR NEW.captured_at IS DISTINCT FROM OLD.captured_at
       OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
       OR NEW.upload_intent_id IS DISTINCT FROM OLD.upload_intent_id THEN
      RAISE EXCEPTION 'BTP_MEDIA_PUBLICATION_IMMUTABLE_SOURCE';
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
      (OLD.status='pending_review' AND NEW.status IN ('published','quarantined'))
      OR (OLD.status='published' AND NEW.status='withdrawn')
    ) THEN
      RAISE EXCEPTION 'BTP_MEDIA_PUBLICATION_TRANSITION_INVALID';
    END IF;

    IF OLD.status IN ('published','withdrawn','quarantined')
       AND (NEW.title IS DISTINCT FROM OLD.title OR NEW.caption IS DISTINCT FROM OLD.caption) THEN
      RAISE EXCEPTION 'BTP_MEDIA_PUBLICATION_TERMINAL_METADATA';
    END IF;
  END IF;

  SELECT * INTO source
    FROM construction_client_media_upload_intents
   WHERE tenant_id=NEW.tenant_id
     AND organization_id=NEW.organization_id
     AND id=NEW.upload_intent_id
   FOR KEY SHARE;

  IF NOT FOUND
     OR source.status <> 'verified'
     OR source.scanner_verdict <> 'clean'
     OR source.verified_at IS NULL
     OR source.private_object_key IS NULL
     OR source.project_id <> NEW.project_id
     OR source.media_type <> NEW.media_type THEN
    RAISE EXCEPTION 'BTP_MEDIA_PUBLICATION_MEDIA_NOT_VERIFIED';
  END IF;

  -- The upload intent is the source of truth; caller-supplied object metadata
  -- is never accepted as publication evidence.
  NEW.private_object_key := source.private_object_key;
  NEW.detected_mime_type := source.actual_mime_type;
  NEW.byte_size := source.actual_byte_size;
  NEW.sha256 := source.sha256;

  IF NEW.progress_publication_id IS NOT NULL THEN
    SELECT * INTO progress
      FROM construction_client_progress_publications
     WHERE tenant_id=NEW.tenant_id
       AND organization_id=NEW.organization_id
       AND id=NEW.progress_publication_id
       AND project_id=NEW.project_id;
    IF NOT FOUND OR progress.status <> 'published' THEN
      RAISE EXCEPTION 'BTP_MEDIA_PUBLICATION_PROGRESS_NOT_PUBLISHED';
    END IF;
  END IF;

  IF NEW.status='published' THEN
    IF TG_OP <> 'UPDATE'
       OR OLD.status <> 'pending_review'
       OR current_setting('tpay.media_publication_context',true) IS DISTINCT FROM 'server_publish'
       OR NEW.published_by IS NULL THEN
      RAISE EXCEPTION 'BTP_MEDIA_PUBLICATION_SERVER_ONLY';
    END IF;
    NEW.published_at := clock_timestamp();
  ELSIF NEW.status='pending_review' OR NEW.status='quarantined' THEN
    NEW.published_by := NULL;
    NEW.published_at := NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_construction_client_media_publication
  ON construction_client_media_publications;
CREATE TRIGGER trg_construction_client_media_publication
BEFORE INSERT OR UPDATE ON construction_client_media_publications
FOR EACH ROW EXECUTE FUNCTION enforce_construction_client_media_publication();

COMMENT ON COLUMN construction_client_media_publications.upload_intent_id IS
  'Required source upload. Publication is permitted only when the linked private object has server-verified bytes and a clean antivirus verdict.';
COMMENT ON FUNCTION enforce_construction_client_media_publication() IS
  'Binds client publication metadata to an immutable verified upload intent; only a server-authorized publication transition can expose media.';
