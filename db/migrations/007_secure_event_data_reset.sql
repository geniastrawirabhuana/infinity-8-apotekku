BEGIN;

CREATE TABLE IF NOT EXISTS invitation_token_epoch (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  valid_after timestamptz NOT NULL DEFAULT '-infinity'::timestamptz
);
INSERT INTO invitation_token_epoch (singleton, valid_after)
VALUES (true, '-infinity'::timestamptz)
ON CONFLICT (singleton) DO NOTHING;
REVOKE ALL ON invitation_token_epoch FROM PUBLIC;
REVOKE ALL ON invitation_token_epoch FROM infinity8_web;
REVOKE ALL ON invitation_token_epoch FROM infinity8_admin;
GRANT SELECT ON invitation_token_epoch TO infinity8_web, infinity8_admin;

CREATE OR REPLACE FUNCTION reset_event_transaction(p_category text, p_admin_identifier text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  deleted jsonb := '{}'::jsonb;
  affected bigint;
BEGIN
  IF p_category IS NULL OR p_category NOT IN ('invitations', 'rsvp', 'guestbook', 'all')
    OR p_admin_identifier IS NULL OR length(p_admin_identifier) < 1 OR length(p_admin_identifier) > 128 THEN
    RAISE EXCEPTION 'Invalid reset request.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(58058, 1);

  IF p_category = 'invitations' THEN
    DELETE FROM public.rsvp_idempotency i USING public.guests g WHERE i.guest_ref = g.id;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('rsvp_idempotency', affected);

    DELETE FROM public.rsvp_responses WHERE guest_ref IS NOT NULL;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('rsvp_responses', affected);

    DELETE FROM public.guestbook_messages WHERE guest_ref IS NOT NULL;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('guestbook_messages', affected);

    DELETE FROM public.guest_token_claims;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('guest_token_claims', affected);

    DELETE FROM public.invitation_short_links;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('invitation_short_links', affected);

    DELETE FROM public.guests;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('guests', affected);

    UPDATE public.invitation_token_epoch
      SET valid_after = date_trunc('milliseconds', clock_timestamp()) + interval '1 millisecond'
      WHERE singleton = true;
  ELSIF p_category = 'rsvp' THEN
    DELETE FROM public.rsvp_idempotency;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('rsvp_idempotency', affected);

    DELETE FROM public.direct_rsvp_idempotency;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('direct_rsvp_idempotency', affected);

    DELETE FROM public.rsvp_responses;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('rsvp_responses', affected);
  ELSIF p_category = 'guestbook' THEN
    DELETE FROM public.guestbook_messages;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('guestbook_messages', affected);
  ELSE
    DELETE FROM public.rsvp_idempotency;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('rsvp_idempotency', affected);

    DELETE FROM public.direct_rsvp_idempotency;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('direct_rsvp_idempotency', affected);

    DELETE FROM public.guestbook_messages;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('guestbook_messages', affected);

    DELETE FROM public.rsvp_responses;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('rsvp_responses', affected);

    DELETE FROM public.guest_token_claims;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('guest_token_claims', affected);

    DELETE FROM public.invitation_short_links;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('invitation_short_links', affected);

    DELETE FROM public.guests;
    GET DIAGNOSTICS affected = ROW_COUNT;
    deleted := deleted || jsonb_build_object('guests', affected);

    UPDATE public.invitation_token_epoch
      SET valid_after = date_trunc('milliseconds', clock_timestamp()) + interval '1 millisecond'
      WHERE singleton = true;
  END IF;

  INSERT INTO public.admin_audit_logs
    (admin_identifier, action, target_type, target_id, previous_state, new_state)
  VALUES
    (p_admin_identifier, 'reset_data', p_category, NULL, NULL, deleted);

  RETURN deleted;
END;
$function$;

REVOKE ALL ON FUNCTION reset_event_transaction(text, text) FROM PUBLIC;
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'infinity8_admin') THEN
    GRANT EXECUTE ON FUNCTION reset_event_transaction(text, text) TO infinity8_admin;
  END IF;
END;
$grant$;

INSERT INTO schema_migrations (version) VALUES ('007_secure_event_data_reset') ON CONFLICT DO NOTHING;
COMMIT;
