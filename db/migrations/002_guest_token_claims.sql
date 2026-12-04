BEGIN;
CREATE TABLE IF NOT EXISTS guest_token_claims (
  token_digest bytea PRIMARY KEY CHECK (length(token_digest) = 32),
  guest_ref uuid NOT NULL REFERENCES guests(id) ON DELETE RESTRICT,
  guest_id varchar(128) NOT NULL,
  guest_name varchar(80) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guest_token_claims_guest_idx ON guest_token_claims (guest_ref);
INSERT INTO schema_migrations (version) VALUES ('002_guest_token_claims') ON CONFLICT DO NOTHING;
COMMIT;
