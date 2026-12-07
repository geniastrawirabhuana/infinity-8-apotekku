'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createEventPool } = require('../lib/event-db');
const { createPublicInvitationManagerServer } = require('../lib/invitation-manager-public-server');
const { createAppServer } = require('../server');
const { hashPassword } = require('../lib/invitation-manager-auth');
const { issueInvitation } = require('../lib/invitations');
const { myRsvp, myRsvpByShortCode, resolveInvitation, submitRsvp, tokenDigest } = require('../lib/event-public-api');

const databaseUrl = process.env.TEST_DATABASE_URL;
const now = Date.UTC(2026, 11, 4, 0);
const secret = crypto.randomBytes(32).toString('hex');
const username = 'test-admin';
const password = 'test-password-only';

async function launch(pool) {
  const server = createPublicInvitationManagerServer({
    secret, publicBaseUrl: 'http://localhost:3000', username,
    passwordHash: hashPassword(password), sessionSecret: crypto.randomBytes(32).toString('hex'),
    now: () => now, pool, generationRateLimit: { limit: 30 }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function request(path, method = 'GET', body, cookie, csrf) {
    const response = await fetch(origin + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        ...(method !== 'GET' ? { Origin: origin } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const text = await response.text();
    return { status: response.status, body: text && response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  }
  const loginResponse = await fetch(origin + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ username, password })
  });
  assert.equal(loginResponse.status, 200);
  const cookie = loginResponse.headers.get('set-cookie').split(';')[0];
  const csrf = (await loginResponse.json()).csrfToken;
  return { request: (path, method, body) => request(path, method, body, cookie, csrf),
    close: () => new Promise((resolve) => server.close(resolve)) };
}

function asAdminRole(pool) {
  return {
    query: (...args) => pool.query(...args),
    async connect() {
      const client = await pool.connect();
      let roleSet = false;
      return {
        async query(sql, values) {
          const result = await client.query(sql, values);
          if (!roleSet && /^\s*BEGIN\b/iu.test(sql)) {
            await client.query('SET LOCAL ROLE infinity8_admin');
            roleSet = true;
          }
          return result;
        },
        release: () => client.release()
      };
    }
  };
}

test('manager generation recovers retries, validates mapping and fills 150 without duplicate registry rows',
  { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async () => {
    const pool = createEventPool(databaseUrl);
    await pool.query('TRUNCATE rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guest_token_claims, invitation_short_links, invitation_slug_reservations, guests RESTART IDENTITY CASCADE');
    // Match the production infinity8_admin grants that this transaction uses.
    // Test databases are sometimes migrated without the separate provisioning SQL.
    await pool.query(`GRANT SELECT ON guests, guest_token_claims, event_settings,
      invitation_token_epoch, invitation_short_links TO infinity8_admin`);
    await pool.query(`GRANT INSERT ON guests, guest_token_claims, admin_audit_logs,
      invitation_short_links TO infinity8_admin`);
    await pool.query('GRANT UPDATE ON guests TO infinity8_admin');
    const adminPool = asAdminRole(pool);
    const grants = await pool.query(`SELECT
      has_table_privilege('infinity8_admin', 'invitation_short_links', 'UPDATE') AS table_update,
      has_column_privilege('infinity8_admin', 'invitation_short_links', 'is_primary', 'UPDATE') AS primary_update,
      has_column_privilege('infinity8_admin', 'invitation_short_links', 'is_name_slug', 'UPDATE') AS name_slug_update,
      has_table_privilege('infinity8_admin', 'invitation_slug_reservations', 'SELECT') AS reservations_select,
      has_table_privilege('infinity8_admin', 'invitation_slug_reservations', 'INSERT') AS reservations_insert`);
    assert.deepEqual(grants.rows[0], { table_update: false, primary_update: true, name_slug_update: true, reservations_select: true, reservations_insert: true });
    const app = await launch(adminPool);
    try {
      const one = [{ guestId: 'G001', guestName: 'Synthetic One' }];
      const first = await app.request('/api/generate', 'POST', { guests: one });
      assert.equal(first.status, 200);
      assert.equal(first.body.createdCount, 1);
      assert.ok(first.body.invitations[0].invitationUrl.startsWith('http://localhost:3000/u/'));
      const oldCode = new URL(first.body.invitations[0].invitationUrl).pathname.split('/').at(-1);
      assert.equal(oldCode, 'synthetic-one');
      assert.equal(new URL(first.body.invitations[0].invitationUrl).search, '');
      assert.equal(new URL(first.body.invitations[0].invitationUrl).hash, '');
      const publicServer = createAppServer({ pool, secret, now: () => now });
      await new Promise((resolve) => publicServer.listen(0, '127.0.0.1', resolve));
      try {
        const page = await fetch(`http://127.0.0.1:${publicServer.address().port}/u/${oldCode}`);
        const html = await page.text();
        assert.equal(page.status, 200);
        assert.equal(page.headers.get('cache-control'), 'no-store, max-age=0');
        assert.match(html, /id="cover-guest-name">Synthetic One</u);
        assert.match(html, /id="guest-name">Synthetic One</u);
      } finally { await new Promise((resolve) => publicServer.close(resolve)); }
      const retry = await app.request('/api/generate', 'POST', { guests: one });
      assert.equal(retry.status, 200);
      assert.equal(retry.body.createdCount, 0);
      assert.equal(retry.body.recoveredCount, 1);
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM guests')).rows[0].count, 1);
      assert.deepEqual(await resolveInvitation(pool, { code: oldCode }, secret, now), { valid: false, guest: null });
      const retryCode = new URL(retry.body.invitations[0].invitationUrl).pathname.split('/').at(-1);
      assert.deepEqual(await resolveInvitation(pool, { code: retryCode }, secret, now), { valid: false, guest: null });
      assert.equal((await myRsvpByShortCode(pool, oldCode, now)).statusCode, 403);

      const conflict = await app.request('/api/generate', 'POST', { guests: [{ guestId: 'G001', guestName: 'Different Person' }] });
      assert.equal(conflict.status, 409);
      const partial = await app.request('/api/generate', 'POST', { guests: [
        { guestId: 'G002', guestName: 'Should Roll Back' }, { guestId: 'G001', guestName: 'Different Person' }
      ] });
      assert.equal(partial.status, 409);
      const concurrent = await Promise.all([app.request('/api/generate', 'POST', { guests: one }),
        app.request('/api/generate', 'POST', { guests: one })]);
      assert.ok(concurrent.every((response) => response.status === 200 && response.body.recoveredCount === 1));
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM guests')).rows[0].count, 1);
      const five = Array.from({ length: 5 }, (_, index) => ({ guestId: `G${String(index + 2).padStart(3, '0')}`,
        guestName: index < 2 ? 'Same Name' : `Synthetic ${index + 2}` }));
      const ten = Array.from({ length: 10 }, (_, index) => ({ guestId: `G${String(index + 7).padStart(3, '0')}`, guestName: `Synthetic ${index + 7}` }));
      const rest = Array.from({ length: 134 }, (_, index) => ({ guestId: `G${String(index + 17).padStart(3, '0')}`, guestName: `Synthetic ${index + 17}` }));
      const outputs = [];
      for (const guests of [five, ten, rest]) {
        const response = await app.request('/api/generate', 'POST', { guests });
        assert.equal(response.status, 200);
        assert.equal(response.body.createdCount, guests.length);
        assert.deepEqual(response.body.invitations.map((item) => item.guestId), guests.map((item) => item.guestId));
        outputs.push(...response.body.invitations);
      }
      assert.equal(outputs.length + 1, 150);
      assert.equal(new URL(outputs.find((item) => item.guestId === 'G002').invitationUrl).pathname.split('/').at(-1), 'same-name');
      assert.equal(new URL(outputs.find((item) => item.guestId === 'G003').invitationUrl).pathname.split('/').at(-1), 'same-name-2');
      assert.equal(new Set([...outputs, first.body.invitations[0]].map((item) => item.invitationUrl)).size, 150);
      for (const item of outputs) {
        const code = new URL(item.invitationUrl).pathname.split('/').at(-1);
        assert.deepEqual(await resolveInvitation(pool, { code }, secret, now), { valid: false, guest: null });
        assert.equal((await myRsvpByShortCode(pool, code, now)).statusCode, 403);
      }
      const status = await app.request('/api/status');
      assert.equal(status.body.remaining, 0);
      assert.equal(status.body.registeredIds.length, 150);
      assert.equal(status.body.recoverableGuests.length, 150);
      const blocked = await app.request('/api/generate', 'POST', { guests: [{ guestId: 'G151', guestName: 'Over capacity' }] });
      assert.equal(blocked.status, 409);
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM guests')).rows[0].count, 150);

      const renamed = await app.request('/api/generate', 'POST', { guests: [{ guestId: 'G001', guestName: 'Synthetic One Updated', previousCode: oldCode }] });
      assert.equal(renamed.status, 200);
      const newCode = new URL(renamed.body.invitations[0].invitationUrl).pathname.split('/').at(-1);
      assert.equal(newCode, 'synthetic-one-updated');
      const aliasServer = createAppServer({ pool, secret, now: () => now });
      await new Promise((resolve) => aliasServer.listen(0, '127.0.0.1', resolve));
      try {
        const aliasPage = await fetch(`http://127.0.0.1:${aliasServer.address().port}/u/${oldCode}`);
        assert.equal(aliasPage.status, 200);
        assert.match(await aliasPage.text(), /id="guest-name">Synthetic One Updated</u);
      } finally { await new Promise((resolve) => aliasServer.close(resolve)); }
      const preservedExpiry = await pool.query(`SELECT code, expires_at FROM invitation_short_links WHERE code = ANY($1) ORDER BY code`, [[oldCode, newCode]]);
      assert.equal(preservedExpiry.rows.length, 2);
      assert.equal(new Date(preservedExpiry.rows[0].expires_at).getTime(), new Date(preservedExpiry.rows[1].expires_at).getTime());
      assert.equal((await myRsvpByShortCode(pool, oldCode, now)).statusCode, 403);
      const saved = await submitRsvp(pool, { invitationCode: newCode, submissionId: crypto.randomUUID(), name: 'RSVP Name', attendance: 'attending',
        guestCount: 1, message: 'Synthetic wish', idempotencyKey: crypto.randomUUID() }, secret, now);
      assert.equal(saved.saved, true);
      assert.equal((await myRsvpByShortCode(pool, oldCode, now)).statusCode, 403);
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM guests')).rows[0].count, 150);
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM guestbook_messages')).rows[0].count, 1);
      const exported = await app.request('/api/admin/export?type=guests');
      assert.equal(exported.status, 200);
      const expectedExportRows = await pool.query(`SELECT count(*)::int AS count FROM guests g
        LEFT JOIN invitation_short_links s ON s.guest_ref = g.id AND s.is_primary WHERE g.invitation_status <> 'void'`);
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM invitation_short_links WHERE guest_ref = (SELECT id FROM guests WHERE guest_id = $1) AND is_primary', ['G001'])).rows[0].count, 1);
      assert.equal(exported.body.trim().split('\r\n').length, expectedExportRows.rows[0].count + 1);
      assert.match(exported.body, /invitation_url/u);
      assert.match(exported.body, new RegExp(renamed.body.invitations[0].invitationUrl.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'));
    } finally {
      await app.close();
      await pool.query('TRUNCATE rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guest_token_claims, invitation_short_links, invitation_slug_reservations, guests RESTART IDENTITY CASCADE');
      await pool.end();
    }
  });

test('retry rejects ambiguous duplicate IDs while preserving both existing tokens',
  { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async () => {
    const pool = createEventPool(databaseUrl);
    await pool.query('TRUNCATE rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guest_token_claims, invitation_short_links, invitation_slug_reservations, guests RESTART IDENTITY CASCADE');
    const old = issueInvitation({ guestId: 'G001', guestName: 'Synthetic UAT' }, secret, now);
    await pool.query('INSERT INTO guests (guest_id, guest_name, token_digest) VALUES ($1,$2,$3)', ['G001', 'Synthetic UAT', tokenDigest(old)]);
    await pool.query('INSERT INTO guests (guest_id, guest_name, token_digest) VALUES ($1,$2,$3)', ['G001', 'Synthetic UAT', tokenDigest(issueInvitation({ guestId: 'G001', guestName: 'Synthetic UAT' }, secret, now))]);
    const app = await launch(pool);
    try {
      const response = await app.request('/api/generate', 'POST', { guests: [{ guestId: 'G001', guestName: 'Synthetic UAT' }] });
      assert.equal(response.status, 409);
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM guests')).rows[0].count, 2);
      assert.equal((await myRsvp(pool, old, secret, now)).attendance, null);
      const explicit = await app.request('/api/generate', 'POST', { guests: [{ guestId: 'G001', guestName: 'Synthetic UAT', previousToken: old }] });
      assert.equal(explicit.status, 200);
      const code = new URL(explicit.body.invitations[0].invitationUrl).pathname.split('/').at(-1);
      assert.deepEqual(await resolveInvitation(pool, { code }, secret, now), { valid: false, guest: null });
    } finally {
      await app.close();
      await pool.query('TRUNCATE rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guest_token_claims, invitation_short_links, invitation_slug_reservations, guests RESTART IDENTITY CASCADE');
      await pool.end();
    }
  });
