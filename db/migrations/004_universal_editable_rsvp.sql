BEGIN;
ALTER TABLE rsvp_responses DROP CONSTRAINT IF EXISTS rsvp_responses_guest_ref_key;
ALTER TABLE rsvp_responses ALTER COLUMN guest_ref DROP NOT NULL;
ALTER TABLE rsvp_responses ADD COLUMN IF NOT EXISTS submission_id uuid;
ALTER TABLE rsvp_responses ADD COLUMN IF NOT EXISTS submitter_name varchar(80);
ALTER TABLE rsvp_responses ADD COLUMN IF NOT EXISTS invitation_source varchar(16) NOT NULL DEFAULT 'direct'
  CHECK (invitation_source IN ('personal','direct'));
ALTER TABLE rsvp_responses ADD CONSTRAINT rsvp_submission_identity_check
  CHECK (guest_ref IS NOT NULL OR submission_id IS NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS rsvp_submission_id_idx ON rsvp_responses (submission_id) WHERE submission_id IS NOT NULL;

ALTER TABLE guestbook_messages ALTER COLUMN guest_ref DROP NOT NULL;
ALTER TABLE guestbook_messages ADD COLUMN IF NOT EXISTS submission_id uuid;
ALTER TABLE guestbook_messages ADD COLUMN IF NOT EXISTS invitation_source varchar(16) NOT NULL DEFAULT 'direct'
  CHECK (invitation_source IN ('personal','direct'));
ALTER TABLE guestbook_messages ADD CONSTRAINT message_submission_identity_check
  CHECK (guest_ref IS NOT NULL OR submission_id IS NOT NULL);
UPDATE rsvp_responses SET invitation_source = 'personal' WHERE guest_ref IS NOT NULL;
UPDATE guestbook_messages SET invitation_source = 'personal' WHERE guest_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS guestbook_submission_idx ON guestbook_messages (submission_id, status);

CREATE TABLE IF NOT EXISTS direct_rsvp_idempotency (
  submission_id uuid NOT NULL,
  request_key uuid NOT NULL,
  response jsonb,
  request_hash bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (submission_id, request_key)
);
INSERT INTO schema_migrations (version) VALUES ('004_universal_editable_rsvp') ON CONFLICT DO NOTHING;
COMMIT;
