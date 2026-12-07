BEGIN;

ALTER TABLE guests ADD COLUMN IF NOT EXISTS phone_number varchar(15);
ALTER TABLE guests DROP CONSTRAINT IF EXISTS guests_phone_number_check;
ALTER TABLE guests ADD CONSTRAINT guests_phone_number_check
  CHECK (phone_number IS NULL OR phone_number ~ '^\d{8,15}$');

INSERT INTO schema_migrations (version)
VALUES ('014_guest_whatsapp_phone')
ON CONFLICT DO NOTHING;

COMMIT;
