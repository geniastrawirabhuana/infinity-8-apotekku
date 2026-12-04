'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createEventPool } = require('../lib/event-db');
const { createPublicInvitationManagerServer } = require('../lib/invitation-manager-public-server');
const { createManagerAuth, hashPassword } = require('../lib/invitation-manager-auth');
const { submitRsvp } = require('../lib/event-public-api');
const { issueInvitationV1 } = require('../lib/invitations');
const { createAppServer } = require('../server');

const databaseUrl = process.env.TEST_DATABASE_URL;
const secret = crypto.randomBytes(32).toString('hex');
const sessionSecret = crypto.randomBytes(32).toString('hex');
const now = Date.UTC(2026, 11, 3, 12);

test('admin session expires and invalid signed cookie is rejected', () => {
  let clock = now;
  const auth = createManagerAuth({ username: 'test-admin', passwordHash: hashPassword('synthetic-test-password-32'), sessionSecret, now: () => clock, sessionTtlMs: 1000 });
  const session = auth.createSession();
  const cookie = `__Host-infinity8_manager=${session.cookieValue}`;
  assert.ok(auth.parseCookie(cookie));
  assert.equal(auth.parseCookie(cookie + 'x'), null);
  clock += 1001;
  assert.equal(auth.parseCookie(cookie), null);
});

test('WO-044 admin authentication, registry, settings, moderation, export and audit', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async () => {
  const pool = createEventPool(databaseUrl);
  await pool.query('TRUNCATE rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guests RESTART IDENTITY CASCADE');
  const server = createPublicInvitationManagerServer({ pool, secret, publicBaseUrl: 'http://localhost:3000', username: 'test-admin',
    passwordHash: hashPassword('synthetic-test-password-32'), sessionSecret, now: () => now });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  let websiteContentBefore;
  const request = async (path, method = 'GET', body, cookie, csrf) => {
    const headers = { Origin: origin };
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; if (csrf) headers['X-CSRF-Token'] = csrf; }
    if (cookie) headers.Cookie = cookie;
    return fetch(origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  };
  try {
    assert.equal((await request('/api/admin/dashboard')).status, 401);
    assert.equal((await request('/api/auth/login', 'POST', { username: 'test-admin', password: 'incorrect' })).status, 401);
    const login = await request('/api/auth/login', 'POST', { username: 'test-admin', password: 'synthetic-test-password-32' });
    assert.equal(login.status, 200);
    assert.match(login.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Strict/u);
    const cookie = login.headers.get('set-cookie').split(';', 1)[0];
    const csrf = (await login.json()).csrfToken;
    assert.equal((await request('/api/admin/settings', 'PATCH', { publication_mode: 'auto' }, cookie)).status, 403);
    const generated = await request('/api/generate', 'POST', { guests: [{ guestId: 'G001', guestName: 'Synthetic One' }] }, cookie, csrf);
    assert.equal(generated.status, 200);
    const invitationUrl = (await generated.json()).invitations[0].invitationUrl;
    assert.match(invitationUrl, /^http:\/\/localhost:3000\/u\//u);
    const invitationCode = new URL(invitationUrl).pathname.split('/').at(-1);
    const duplicateImport = await request('/api/admin/guests/import', 'POST', { csv: 'guestId,guestName\nG001,Another Synthetic\n' }, cookie, csrf);
    assert.equal(duplicateImport.status, 409);
    const namedImport = await request('/api/admin/guests/import', 'POST', { csv: 'guestName\nSynthetic Name Only\n' }, cookie, csrf);
    assert.equal(namedImport.status, 200);
    assert.equal((await namedImport.json()).imported, 1);
    const legacyToken = issueInvitationV1({ guestId: 'G001', guestName: 'Legacy Synthetic' }, secret, now);
    const legacyCsv = `guestId,guestName,invitationUrl\nG001,Legacy Synthetic,https://legacy.example/#/undangan/${legacyToken}\n`;
    const legacyImport = await request('/api/admin/guests/import', 'POST', { csv: legacyCsv }, cookie, csrf);
    assert.equal((await legacyImport.json()).imported, 1);
    const registry = await request('/api/admin/guests', 'GET', undefined, cookie);
    const importedGuests = (await registry.json()).guests;
    assert.equal(importedGuests.length, 3);
    assert.equal(importedGuests.find((guest) => guest.guest_name === 'Synthetic Name Only').guest_id, 'G002');
    assert.equal((await request('/api/admin/dashboard', 'GET', undefined, cookie)).status, 200);
    const settings = await request('/api/admin/settings', 'PATCH', { publication_mode: 'auto' }, cookie, csrf);
    assert.deepEqual(await settings.json(), { saved: true });
    assert.equal((await (await request('/api/admin/settings', 'GET', undefined, cookie)).json()).publication_mode, 'auto');
    const contentResponse = await request('/api/admin/website-content', 'GET', undefined, cookie);
    const contentState = await contentResponse.json();
    websiteContentBefore = structuredClone(contentState);
    assert.equal(contentResponse.status, 200);
    assert.equal(contentState.published, null);
    const websiteDraft = contentState.draft;
    websiteDraft.event.visible = true;
    websiteDraft.event.tagline = 'Peduli Tanpa Henti';
    const savedDraft = await request('/api/admin/website-content', 'PUT', { content: websiteDraft }, cookie, csrf);
    assert.deepEqual(await savedDraft.json(), { saved: true });
    const preview = await request('/api/admin/website-content/preview', 'POST', { content: websiteDraft }, cookie, csrf);
    assert.equal((await preview.json()).preview.event.visible, true);
    assert.deepEqual(await (await request('/api/admin/website-content/publish', 'POST', {}, cookie, csrf)).json(), { published: true });
    const publicServer = createAppServer({ pool, secret });
    await new Promise((resolve) => publicServer.listen(0, '127.0.0.1', resolve));
    try {
      const publicContent = await fetch(`http://127.0.0.1:${publicServer.address().port}/api/website-content`);
      const publicPayload = await publicContent.json();
      assert.equal(publicPayload.published, true);
      assert.equal(publicPayload.content.event.visible, true);
      assert.equal(Object.hasOwn(publicPayload, 'draft'), false);
    } finally { await new Promise((resolve) => publicServer.close(resolve)); }
    const publishedTagline = websiteDraft.event.tagline;
    websiteDraft.event.tagline = 'Draft only';
    await request('/api/admin/website-content', 'PUT', { content: websiteDraft }, cookie, csrf);
    const contentRows = (await pool.query('SELECT draft->\'event\'->>\'tagline\' AS draft_tagline, published->\'event\'->>\'tagline\' AS published_tagline FROM website_content_state WHERE singleton = true')).rows[0];
    assert.equal(contentRows.draft_tagline, 'Draft only');
    assert.equal(contentRows.published_tagline, publishedTagline);
    const saved = await submitRsvp(pool, { invitationCode, submissionId: crypto.randomUUID(), name: 'Synthetic One', attendance: 'attending', message: 'Synthetic greeting', idempotencyKey: crypto.randomUUID() }, secret, now);
    assert.equal(saved.saved, true);
    assert.equal(saved.publication, 'published');
    const messages = await request('/api/admin/guestbook/messages', 'GET', undefined, cookie);
    const messageId = (await messages.json()).messages[0].id;
    const injectionSearch = await request('/api/admin/guestbook/messages?search=%27%20OR%20TRUE%20--', 'GET', undefined, cookie);
    assert.equal((await injectionSearch.json()).messages.length, 0);
    const hide = await request(`/api/admin/guestbook/messages/${messageId}/status`, 'PATCH', { status: 'hidden' }, cookie, csrf);
    assert.equal((await hide.json()).status, 'hidden');
    const bulk = await request('/api/admin/guestbook/bulk-moderation', 'POST', { ids: [messageId], status: 'published' }, cookie, csrf);
    assert.equal((await bulk.json()).updated, 1);
    const dashboard = await request('/api/admin/dashboard', 'GET', undefined, cookie);
    assert.equal((await dashboard.json()).attending, 1);
    const unconfirmed = await request('/api/admin/rsvp?status=unconfirmed&search=G002', 'GET', undefined, cookie);
    assert.equal((await unconfirmed.json()).responses[0].guest_id, 'G002');
    const unconfirmedCsv = await request('/api/admin/export?type=rsvp&status=unconfirmed', 'GET', undefined, cookie);
    assert.equal(unconfirmedCsv.status, 200);
    assert.match(await unconfirmedCsv.text(), /G002/u);
    const exportResponse = await request('/api/admin/export?type=messages', 'GET', undefined, cookie);
    assert.equal(exportResponse.status, 200);
    assert.match(await exportResponse.text(), /Synthetic greeting/u);
    const audit = await request('/api/admin/audit-logs', 'GET', undefined, cookie);
    assert.ok((await audit.json()).logs.length >= 2);
    const remaining = Array.from({ length: 147 }, (_, index) => ({ guestId: `G${String(index + 3).padStart(3, '0')}`, guestName: `Synthetic Capacity ${index + 3}` }));
    const capacity = await request('/api/generate', 'POST', { guests: remaining }, cookie, csrf);
    assert.equal((await capacity.json()).invitations.length, 147);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM guests')).rows[0].count, 150);
    assert.equal((await request('/api/generate', 'POST', { guests: [{ guestId: 'G151', guestName: 'Overflow Synthetic' }] }, cookie, csrf)).status, 409);
    assert.equal((await request('/api/auth/logout', 'POST', {}, cookie, csrf)).status, 204);
    assert.equal((await request('/api/admin/dashboard', 'GET', undefined, cookie)).status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await pool.query('TRUNCATE rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guests RESTART IDENTITY CASCADE');
    await pool.query("UPDATE event_settings SET setting_value = 'manual' WHERE setting_key = 'publication_mode'");
    if (websiteContentBefore) await pool.query('UPDATE website_content_state SET draft = $1::jsonb, published = $2::jsonb, published_at = $3 WHERE singleton = true', [JSON.stringify(websiteContentBefore.draft), websiteContentBefore.published ? JSON.stringify(websiteContentBefore.published) : null, websiteContentBefore.published_at]);
    await pool.end();
  }
});
