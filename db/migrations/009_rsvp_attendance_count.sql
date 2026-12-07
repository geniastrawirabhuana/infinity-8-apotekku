BEGIN;

UPDATE rsvp_responses
SET guest_count = CASE WHEN attendance_status = 'attending' THEN GREATEST(COALESCE(guest_count, 1), 1) ELSE 0 END
WHERE guest_count IS NULL
   OR (attendance_status = 'attending' AND guest_count < 1)
   OR (attendance_status = 'not_attending' AND guest_count <> 0);

ALTER TABLE rsvp_responses DROP CONSTRAINT IF EXISTS rsvp_responses_guest_count_check;
ALTER TABLE rsvp_responses ALTER COLUMN guest_count TYPE integer USING guest_count::integer;
ALTER TABLE rsvp_responses ALTER COLUMN guest_count SET NOT NULL;
ALTER TABLE rsvp_responses ADD CONSTRAINT rsvp_responses_guest_count_check
  CHECK ((attendance_status = 'attending' AND guest_count >= 1)
      OR (attendance_status = 'not_attending' AND guest_count = 0));

INSERT INTO schema_migrations (version) VALUES ('009_rsvp_attendance_count') ON CONFLICT DO NOTHING;
COMMIT;
