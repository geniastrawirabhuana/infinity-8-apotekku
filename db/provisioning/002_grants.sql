-- Run as the migration role after all versioned migrations have completed.
-- Rerunning GRANT statements is safe.
GRANT SELECT ON guests, guest_token_claims, event_settings, rsvp_responses,
  rsvp_idempotency, direct_rsvp_idempotency, public_guestbook_messages TO infinity8_web;
GRANT INSERT ON rsvp_responses, guestbook_messages, rsvp_idempotency, direct_rsvp_idempotency TO infinity8_web;
GRANT UPDATE ON rsvp_responses TO infinity8_web;
GRANT SELECT ON guestbook_messages TO infinity8_web;
GRANT EXECUTE ON FUNCTION count_active_guest_messages(uuid) TO infinity8_web;
GRANT SELECT ON invitation_short_links, website_content_state TO infinity8_web;

GRANT SELECT ON guests, guest_token_claims, event_settings, rsvp_responses,
  guestbook_messages, admin_audit_logs TO infinity8_admin;
GRANT INSERT ON guests, guest_token_claims, admin_audit_logs TO infinity8_admin;
GRANT UPDATE ON guests, guestbook_messages, event_settings TO infinity8_admin;
GRANT SELECT, INSERT ON invitation_short_links TO infinity8_admin;
GRANT UPDATE (is_primary, is_name_slug) ON invitation_short_links TO infinity8_admin;
GRANT SELECT, UPDATE ON website_content_state TO infinity8_admin;
GRANT SELECT, INSERT, UPDATE ON admin_auth_credentials TO infinity8_admin;

-- No application role receives DELETE, TRUNCATE, CREATE, or migration-ledger access.
