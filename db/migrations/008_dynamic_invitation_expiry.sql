BEGIN;

-- Preserve the existing short-link expiry while allowing the administrator to
-- manage the default for newly generated links.
INSERT INTO event_settings (setting_key, setting_value)
VALUES ('invitation_expiry_at', '2026-12-30T16:00:00.000Z')
ON CONFLICT (setting_key) DO NOTHING;

INSERT INTO schema_migrations (version)
VALUES ('008_dynamic_invitation_expiry')
ON CONFLICT DO NOTHING;

COMMIT;
