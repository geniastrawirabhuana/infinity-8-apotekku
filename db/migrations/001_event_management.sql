BEGIN;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS guests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guest_id varchar(128) NOT NULL,
  guest_name varchar(80) NOT NULL,
  invitation_status varchar(20) NOT NULL DEFAULT 'created' CHECK (invitation_status IN ('created','exported','void')),
  token_digest bytea UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (length(btrim(guest_id)) > 0 AND length(btrim(guest_name)) > 0),
  CHECK (token_digest IS NULL OR length(token_digest) = 32)
);
CREATE INDEX IF NOT EXISTS guests_guest_id_idx ON guests (guest_id);
CREATE INDEX IF NOT EXISTS guests_name_idx ON guests (lower(guest_name));

CREATE TABLE IF NOT EXISTS rsvp_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guest_ref uuid NOT NULL UNIQUE REFERENCES guests(id) ON DELETE RESTRICT,
  attendance_status varchar(16) NOT NULL CHECK (attendance_status IN ('attending','not_attending')),
  guest_count smallint CHECK (guest_count BETWEEN 0 AND 3),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS guestbook_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guest_ref uuid NOT NULL REFERENCES guests(id) ON DELETE RESTRICT,
  guest_name varchar(80) NOT NULL,
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 500),
  status varchar(16) NOT NULL CHECK (status IN ('pending','published','hidden','rejected','deleted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  moderated_at timestamptz,
  moderated_by varchar(128),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS guestbook_public_idx ON guestbook_messages (created_at DESC, id DESC) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS guestbook_guest_idx ON guestbook_messages (guest_ref, status);
CREATE INDEX IF NOT EXISTS guestbook_admin_idx ON guestbook_messages (status, created_at DESC);

CREATE TABLE IF NOT EXISTS event_settings (
  setting_key varchar(64) PRIMARY KEY,
  setting_value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by varchar(128)
);
INSERT INTO event_settings (setting_key, setting_value) VALUES
  ('guestbook_enabled','true'),
  ('publication_mode','manual'),
  ('max_message_length','500'),
  ('messages_per_guest','3'),
  ('public_page_size','5')
ON CONFLICT (setting_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_identifier varchar(128) NOT NULL,
  action varchar(80) NOT NULL,
  target_type varchar(64) NOT NULL,
  target_id uuid,
  previous_state jsonb,
  new_state jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_created_idx ON admin_audit_logs (created_at DESC);

CREATE TABLE IF NOT EXISTS rsvp_idempotency (
  guest_ref uuid NOT NULL REFERENCES guests(id) ON DELETE RESTRICT,
  request_key uuid NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guest_ref, request_key)
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version varchar(80) PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO schema_migrations (version) VALUES ('001_event_management') ON CONFLICT DO NOTHING;
COMMIT;
