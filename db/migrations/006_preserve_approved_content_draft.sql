BEGIN;

-- Populate only default, empty editor fields. Existing administrator edits remain intact.
UPDATE website_content_state
SET draft = jsonb_set(
  jsonb_set(draft, '{gallery}', '[
    {"title":"Our Journey","description":"","videoUrl":"","imageUrl":"","thumbnail":"","visible":true},
    {"title":"Management Message","description":"","videoUrl":"","imageUrl":"","thumbnail":"","visible":true},
    {"title":"Charity for Humanity","description":"","videoUrl":"","imageUrl":"","thumbnail":"","visible":true}
  ]'::jsonb),
  '{cover,logo}', '"assets/logo/logo.png"'::jsonb
)
WHERE singleton = true
  AND draft->'gallery' = '[]'::jsonb
  AND draft->'cover'->>'logo' = 'assets/brand/infinity/01_Logo_Vertikal/Infinity_vertikal_merah.svg';

INSERT INTO schema_migrations (version) VALUES ('006_preserve_approved_content_draft') ON CONFLICT DO NOTHING;
COMMIT;
