BEGIN;

ALTER TABLE guests ADD COLUMN IF NOT EXISTS distribution_pic varchar(160);
ALTER TABLE guests ADD COLUMN IF NOT EXISTS distribution_status varchar(16) NOT NULL DEFAULT 'not_sent';
ALTER TABLE guests ADD COLUMN IF NOT EXISTS distribution_sent_at timestamptz;
ALTER TABLE guests DROP CONSTRAINT IF EXISTS guests_distribution_status_check;
ALTER TABLE guests ADD CONSTRAINT guests_distribution_status_check CHECK (
  (distribution_status = 'sent' AND distribution_sent_at IS NOT NULL)
  OR (distribution_status = 'not_sent' AND distribution_sent_at IS NULL)
);

REVOKE SELECT ON guests FROM infinity8_web;
GRANT SELECT (id, guest_id, guest_name, invitation_status, token_digest, created_at, updated_at, phone_number) ON guests TO infinity8_web;
GRANT UPDATE (distribution_pic, distribution_status, distribution_sent_at, phone_number, updated_at) ON guests TO infinity8_admin;

INSERT INTO schema_migrations (version) VALUES ('015_invitation_distribution') ON CONFLICT DO NOTHING;
COMMIT;
