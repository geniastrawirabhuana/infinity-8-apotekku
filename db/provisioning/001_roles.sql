-- Run once as the owner of a dedicated, empty event database before migrations.
-- These group roles cannot log in. Create distinct login identities separately and
-- grant each exactly one group role; supply passwords through a secure operator path.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'infinity8_migration') THEN
    CREATE ROLE infinity8_migration NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'infinity8_web') THEN
    CREATE ROLE infinity8_web NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'infinity8_admin') THEN
    CREATE ROLE infinity8_admin NOLOGIN;
  END IF;
END $$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO infinity8_migration;
GRANT USAGE ON SCHEMA public TO infinity8_web, infinity8_admin;

DO $$ BEGIN
  EXECUTE format('GRANT CONNECT, CREATE ON DATABASE %I TO infinity8_migration', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO infinity8_web, infinity8_admin', current_database());
END $$;
