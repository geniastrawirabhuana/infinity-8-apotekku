BEGIN;

-- Conflict handling also updates this metadata flag when a slug is reissued.
GRANT UPDATE (is_name_slug) ON invitation_short_links TO infinity8_admin;

INSERT INTO schema_migrations (version)
VALUES ('012_invitation_slug_label_update')
ON CONFLICT DO NOTHING;

COMMIT;
