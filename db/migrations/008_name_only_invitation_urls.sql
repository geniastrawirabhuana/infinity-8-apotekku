BEGIN;

ALTER TABLE invitation_short_links
  ADD COLUMN IF NOT EXISTS is_primary boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_name_slug boolean NOT NULL DEFAULT false;

WITH ranked AS (
  SELECT code, row_number() OVER (PARTITION BY guest_ref ORDER BY created_at DESC, code) AS position
  FROM invitation_short_links
)
UPDATE invitation_short_links s SET is_primary = (ranked.position = 1)
FROM ranked WHERE ranked.code = s.code;

CREATE UNIQUE INDEX IF NOT EXISTS invitation_short_links_one_primary_per_guest
  ON invitation_short_links (guest_ref) WHERE is_primary;

-- Holds only a SHA-256 slug fingerprint and the immutable guest UUID. It is
-- intentionally retained by the event reset function so retired slugs cannot
-- be assigned to a later guest after G001 is reused.
CREATE TABLE IF NOT EXISTS invitation_slug_reservations (
  slug_hash bytea PRIMARY KEY CHECK (octet_length(slug_hash) = 32),
  guest_ref uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON invitation_slug_reservations FROM PUBLIC, infinity8_web;
GRANT SELECT, INSERT ON invitation_slug_reservations TO infinity8_admin;

INSERT INTO schema_migrations (version) VALUES ('008_name_only_invitation_urls') ON CONFLICT DO NOTHING;
COMMIT;
