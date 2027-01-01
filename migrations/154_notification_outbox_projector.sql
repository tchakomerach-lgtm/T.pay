-- Notification Producers 003: consume the existing durable domain outbox.
-- This is an adapter over outbox_events, not a competing event bus.
CREATE TABLE IF NOT EXISTS notification_outbox_failures (
  event_id uuid PRIMARY KEY REFERENCES outbox_events(id),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  event_type text NOT NULL,
  failure_code text NOT NULL CHECK (length(failure_code) BETWEEN 1 AND 100),
  attempts integer NOT NULL CHECK (attempts > 0),
  first_failed_at timestamptz NOT NULL,
  last_failed_at timestamptz NOT NULL,
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_notification_outbox_failures_open
  ON notification_outbox_failures(last_failed_at DESC)
  WHERE resolved_at IS NULL;

COMMENT ON TABLE notification_outbox_failures IS
  'Dead-letter evidence for malformed notification projections. Contains no raw domain payload or secrets.';

REVOKE ALL ON notification_outbox_failures FROM PUBLIC;
