BEGIN;
ALTER TABLE rsvp_idempotency ADD COLUMN IF NOT EXISTS request_hash bytea;
INSERT INTO schema_migrations (version) VALUES ('002_idempotency_payload') ON CONFLICT DO NOTHING;
COMMIT;
