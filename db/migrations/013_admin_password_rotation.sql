BEGIN;

CREATE TABLE IF NOT EXISTS admin_auth_credentials (
  username varchar(128) PRIMARY KEY,
  password_hash text NOT NULL CHECK (password_hash ~ '^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$'),
  credential_version bigint NOT NULL DEFAULT 1 CHECK (credential_version > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by varchar(128) NOT NULL
);
ALTER TABLE admin_auth_credentials DROP CONSTRAINT IF EXISTS admin_auth_credentials_password_hash_check;
ALTER TABLE admin_auth_credentials ADD CONSTRAINT admin_auth_credentials_password_hash_check
  CHECK (password_hash ~ '^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$');

REVOKE ALL ON admin_auth_credentials FROM PUBLIC;
REVOKE ALL ON admin_auth_credentials FROM infinity8_web;
GRANT SELECT, INSERT, UPDATE ON admin_auth_credentials TO infinity8_admin;

INSERT INTO schema_migrations (version)
VALUES ('013_admin_password_rotation')
ON CONFLICT DO NOTHING;

COMMIT;
