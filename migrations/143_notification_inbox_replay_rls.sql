-- Notification Backend 002: inbox projection, durable replay journal and recipient RLS.
-- Existing notification_intents remains the delivery/idempotency source; this extends it.
ALTER TABLE notification_intents
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'system',
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS title text,
  ADD COLUMN IF NOT EXISTS body text,
  ADD COLUMN IF NOT EXISTS resource_type text,
  ADD COLUMN IF NOT EXISTS resource_id text,
  ADD COLUMN IF NOT EXISTS read_at timestamptz,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE notification_intents
  DROP CONSTRAINT IF EXISTS notification_category_check,
  ADD CONSTRAINT notification_category_check CHECK (category IN ('payment','security','organization','education','microfinance','tontine','marketplace','project','system')),
  DROP CONSTRAINT IF EXISTS notification_priority_check,
  ADD CONSTRAINT notification_priority_check CHECK (priority IN ('low','normal','high','critical')),
  DROP CONSTRAINT IF EXISTS notification_title_length_check,
  ADD CONSTRAINT notification_title_length_check CHECK (title IS NULL OR length(title) BETWEEN 1 AND 180),
  DROP CONSTRAINT IF EXISTS notification_body_length_check,
  ADD CONSTRAINT notification_body_length_check CHECK (body IS NULL OR length(body) <= 2000),
  DROP CONSTRAINT IF EXISTS notification_metadata_object_check,
  ADD CONSTRAINT notification_metadata_object_check CHECK (jsonb_typeof(metadata) = 'object');

CREATE INDEX IF NOT EXISTS idx_notification_inbox_recipient
  ON notification_intents (organization_id, recipient_user_id, created_at DESC, id)
  WHERE channel = 'in_app' AND sent_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notification_inbox_unread
  ON notification_intents (organization_id, recipient_user_id, created_at DESC)
  WHERE channel = 'in_app' AND sent_at IS NOT NULL AND read_at IS NULL;

CREATE TABLE IF NOT EXISTS notification_inbox_events (
  sequence_id bigserial PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  recipient_user_id uuid NOT NULL,
  notification_id uuid NOT NULL REFERENCES notification_intents(id),
  event_type text NOT NULL CHECK (event_type IN ('notification.created','notification.updated','notification.read','notification.deleted')),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT notification_inbox_event_payload_object CHECK (jsonb_typeof(payload) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_notification_inbox_events_replay
  ON notification_inbox_events (organization_id, recipient_user_id, sequence_id);

CREATE OR REPLACE FUNCTION public.tpay_current_notification_actor_id()
RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE
AS $function$
  SELECT NULLIF(current_setting('tpay.actor_id', true), '')::uuid
$function$;

ALTER TABLE notification_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_inbox_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS notification_intents_recipient_scope ON notification_intents;
CREATE POLICY notification_intents_recipient_scope ON notification_intents
  FOR SELECT
  USING (
    organization_id = public.tpay_current_organization_id()
    AND recipient_user_id = public.tpay_current_notification_actor_id()
    AND channel = 'in_app'
  );

DROP POLICY IF EXISTS notification_intents_recipient_update ON notification_intents;
CREATE POLICY notification_intents_recipient_update ON notification_intents
  FOR UPDATE
  USING (
    organization_id = public.tpay_current_organization_id()
    AND recipient_user_id = public.tpay_current_notification_actor_id()
    AND channel = 'in_app'
  )
  WITH CHECK (
    organization_id = public.tpay_current_organization_id()
    AND recipient_user_id = public.tpay_current_notification_actor_id()
    AND channel = 'in_app'
  );

DROP POLICY IF EXISTS notification_inbox_events_recipient_scope ON notification_inbox_events;
CREATE POLICY notification_inbox_events_recipient_scope ON notification_inbox_events
  FOR SELECT
  USING (
    organization_id = public.tpay_current_organization_id()
    AND recipient_user_id = public.tpay_current_notification_actor_id()
  );

-- The event journal is append-only for application roles.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON notification_inbox_events FROM PUBLIC;
GRANT SELECT ON notification_inbox_events TO PUBLIC;
REVOKE INSERT, DELETE, TRUNCATE ON notification_intents FROM PUBLIC;
COMMENT ON TABLE notification_inbox_events IS
  'Durable recipient-scoped replay journal for Notification Center. Sequence IDs are replay cursors, not authorization tokens.';
COMMENT ON COLUMN notification_intents.metadata IS
  'Non-sensitive, schema-validated display metadata only; never store secrets, credentials or full payment/customer payloads.';
