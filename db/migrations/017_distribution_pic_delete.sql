BEGIN;

GRANT DELETE ON distribution_pics TO infinity8_admin;

INSERT INTO schema_migrations (version) VALUES ('017_distribution_pic_delete') ON CONFLICT DO NOTHING;
COMMIT;
