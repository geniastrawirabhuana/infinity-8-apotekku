BEGIN;

CREATE TABLE IF NOT EXISTS distribution_pics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pic_name varchar(160) NOT NULL,
  normalized_name varchar(160) NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT distribution_pics_name_nonempty CHECK (length(btrim(pic_name)) > 0),
  CONSTRAINT distribution_pics_normalized_name_unique UNIQUE (normalized_name)
);

ALTER TABLE guests ADD COLUMN IF NOT EXISTS distribution_pic_id uuid REFERENCES distribution_pics(id);
CREATE INDEX IF NOT EXISTS guests_distribution_pic_id_idx ON guests (distribution_pic_id);

WITH normalized AS (
  SELECT DISTINCT ON (normalized_name) normalized_name, pic_name
  FROM (
    SELECT lower(btrim(regexp_replace(normalize(distribution_pic, NFC), '\s+', ' ', 'g'))) AS normalized_name,
      btrim(regexp_replace(normalize(distribution_pic, NFC), '\s+', ' ', 'g')) AS pic_name
    FROM guests
    WHERE distribution_pic IS NOT NULL AND btrim(distribution_pic) <> ''
  ) legacy
  ORDER BY normalized_name, pic_name
)
INSERT INTO distribution_pics (pic_name, normalized_name)
SELECT pic_name, normalized_name FROM normalized
ON CONFLICT (normalized_name) DO NOTHING;

UPDATE guests g SET distribution_pic_id = p.id
FROM distribution_pics p
WHERE g.distribution_pic_id IS NULL AND g.distribution_pic IS NOT NULL
  AND lower(btrim(regexp_replace(normalize(g.distribution_pic, NFC), '\s+', ' ', 'g'))) = p.normalized_name;

REVOKE ALL ON distribution_pics FROM infinity8_web;
GRANT SELECT, INSERT, UPDATE ON distribution_pics TO infinity8_admin;
GRANT UPDATE (distribution_pic_id) ON guests TO infinity8_admin;

INSERT INTO schema_migrations (version) VALUES ('016_distribution_pic_master') ON CONFLICT DO NOTHING;
COMMIT;
