BEGIN;

CREATE VIEW public_guestbook_messages AS
  SELECT id, guest_name, message, created_at
  FROM guestbook_messages WHERE status = 'published';

CREATE FUNCTION count_active_guest_messages(p_guest_ref uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT count(*)::integer FROM public.guestbook_messages
  WHERE guest_ref = p_guest_ref AND status <> 'deleted'
$$;
REVOKE ALL ON FUNCTION count_active_guest_messages(uuid) FROM PUBLIC;

INSERT INTO schema_migrations (version) VALUES ('003_public_guestbook_access') ON CONFLICT DO NOTHING;
COMMIT;
