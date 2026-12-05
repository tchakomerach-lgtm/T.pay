-- BTP-012 tranche 1: client-scoped project access and explicitly published progress.
-- Access is granted only by trusted provisioning; client-supplied project IDs never grant access.

CREATE TABLE IF NOT EXISTS construction_client_project_access (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  client_subject_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','expired')),
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_until timestamptz,
  granted_by uuid NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, project_id)
    REFERENCES construction_projects(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, project_id, client_subject_id),
  CHECK (valid_until IS NULL OR valid_until > valid_from),
  CHECK ((status='revoked') = (revoked_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_construction_client_access_subject
  ON construction_client_project_access(tenant_id, organization_id, client_subject_id, status, valid_from, valid_until);

CREATE TABLE IF NOT EXISTS construction_client_progress_publications (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  site_id uuid,
  milestone_code text,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 180),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 4000),
  progress_percent numeric(5,2) NOT NULL CHECK (progress_percent BETWEEN 0 AND 100),
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('published','withdrawn')),
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, project_id)
    REFERENCES construction_projects(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, project_id, site_id)
    REFERENCES construction_sites(tenant_id, organization_id, project_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id)
);
CREATE INDEX IF NOT EXISTS idx_construction_client_progress_project
  ON construction_client_progress_publications(tenant_id, organization_id, project_id, published_at DESC)
  WHERE status='published';

CREATE TABLE IF NOT EXISTS construction_client_media_publications (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  progress_publication_id uuid,
  media_type text NOT NULL CHECK (media_type IN ('photo','video','model_3d','plan')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 180),
  caption text,
  private_object_key text NOT NULL CHECK (length(btrim(private_object_key)) BETWEEN 1 AND 512),
  detected_mime_type text NOT NULL CHECK (detected_mime_type IN ('image/jpeg','image/png','image/webp','video/mp4','video/webm','model/gltf-binary','model/gltf+json','application/pdf')),
  byte_size bigint NOT NULL CHECK (byte_size > 0 AND byte_size <= 536870912),
  sha256 char(64) NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  captured_at timestamptz,
  uploaded_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review','published','withdrawn','quarantined')),
  published_by uuid,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, project_id)
    REFERENCES construction_projects(tenant_id, organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, organization_id, progress_publication_id)
    REFERENCES construction_client_progress_publications(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  CHECK ((status IN ('published','withdrawn')) = (published_by IS NOT NULL AND published_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_construction_client_media_project
  ON construction_client_media_publications(tenant_id, organization_id, project_id, captured_at DESC)
  WHERE status='published';

CREATE TABLE IF NOT EXISTS construction_client_requests (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  client_subject_id uuid NOT NULL,
  request_type text NOT NULL CHECK (request_type IN ('question','observation','change_request','reservation')),
  subject text NOT NULL CHECK (length(btrim(subject)) BETWEEN 1 AND 180),
  message text NOT NULL CHECK (length(btrim(message)) BETWEEN 1 AND 4000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_review','answered','closed')),
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 12 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id, project_id)
    REFERENCES construction_projects(tenant_id, organization_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, organization_id, id),
  UNIQUE (tenant_id, organization_id, client_subject_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_construction_client_requests_project
  ON construction_client_requests(tenant_id, organization_id, project_id, created_at DESC);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'construction_client_project_access',
    'construction_client_progress_publications',
    'construction_client_media_publications',
    'construction_client_requests'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',table_name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I',table_name || '_tenant_org_scope',table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id=public.tpay_current_tenant_id() AND organization_id=public.tpay_current_organization_id()) WITH CHECK (tenant_id=public.tpay_current_tenant_id() AND organization_id=public.tpay_current_organization_id())',
      table_name || '_tenant_org_scope',table_name
    );
  END LOOP;
END;
$$;

COMMENT ON TABLE construction_client_project_access IS 'Explicit client-subject to project grants. Every portal query must also filter active validity and authenticated subject.';
COMMENT ON TABLE construction_client_progress_publications IS 'Only explicitly published, reviewed progress snapshots are visible to clients; declared field progress is not automatically published.';
COMMENT ON TABLE construction_client_media_publications IS 'Private media metadata only. private_object_key must never be returned to clients; media delivery requires a separate authorized short-lived URL service.';
COMMENT ON TABLE construction_client_requests IS 'Client questions and observations; scoped to the authenticated client subject and assigned project.';
