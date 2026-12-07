BEGIN;

-- The admin generator must retire a former primary URL before inserting the
-- recipient's new primary slug. Keep this scoped to the one required column.
GRANT UPDATE (is_primary) ON invitation_short_links TO infinity8_admin;

INSERT INTO schema_migrations (version)
VALUES ('011_invitation_slug_primary_update')
ON CONFLICT DO NOTHING;

COMMIT;
