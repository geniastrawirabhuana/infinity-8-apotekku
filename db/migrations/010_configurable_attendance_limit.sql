BEGIN;
INSERT INTO event_settings (setting_key, setting_value)
VALUES ('max_attendance_count', '25')
ON CONFLICT (setting_key) DO NOTHING;
INSERT INTO schema_migrations (version) VALUES ('010_configurable_attendance_limit') ON CONFLICT DO NOTHING;
COMMIT;
