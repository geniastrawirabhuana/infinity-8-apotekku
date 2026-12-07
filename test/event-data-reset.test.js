'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createEventPool } = require('../lib/event-db');
const { createPublicInvitationManagerServer } = require('../lib/invitation-manager-public-server');
const { hashPassword } = require('../lib/invitation-manager-auth');
const { issueInvitation } = require('../lib/invitations');
const { guestForToken, myRsvp, resolveInvitation, submitRsvp, tokenDigest } = require('../lib/event-public-api');
const { handleAdminApi } = require('../lib/event-admin-api');
const { slugHash } = require('../lib/name-invitation-slugs');

const databaseUrl = process.env.TEST_DATABASE_URL;
const secret = crypto.randomBytes(32).toString('hex');
const admin = 'wo058-test-admin';
const password = 'wo058-test-password-long';
const now = () => Date.now();

async function clearFixture(pool) {
  await pool.query('DELETE FROM invitation_slug_reservations');
  await pool.query('DELETE FROM direct_rsvp_idempotency');
  await pool.query('DELETE FROM rsvp_idempotency');
  await pool.query('DELETE FROM rsvp_responses');
  await pool.query('DELETE FROM guestbook_messages');
  await pool.query('DELETE FROM guest_token_claims');
  await pool.query('DELETE FROM invitation_short_links');
  await pool.query('DELETE FROM guests');
  await pool.query("DELETE FROM admin_audit_logs WHERE admin_identifier = 'wo058-test-admin'");
  await pool.query("UPDATE invitation_token_epoch SET valid_after = '-infinity'::timestamptz WHERE singleton = true");
}

async function seedFixture(pool) {
  const oldToken = issueInvitation({ guestId: 'G001', guestName: 'Guest Lama' }, secret, now() - 10_000);
  const first = await pool.query('INSERT INTO guests (guest_id, guest_name, token_digest) VALUES ($1,$2,$3) RETURNING id', ['G001', 'Guest Lama', tokenDigest(oldToken)]);
  const second = await pool.query('INSERT INTO guests (guest_id, guest_name, token_digest) VALUES ($1,$2,$3) RETURNING id', ['G002', 'Guest Kedua', null]);
  await pool.query('INSERT INTO guest_token_claims (token_digest, guest_ref, guest_id, guest_name) VALUES ($1,$2,$3,$4)', [tokenDigest(oldToken), first.rows[0].id, 'G001', 'Guest Lama']);
  await pool.query('INSERT INTO invitation_slug_reservations (slug_hash, guest_ref) VALUES ($1,$2)', [slugHash('guest-lama'), first.rows[0].id]);
  await pool.query("INSERT INTO invitation_short_links (code, guest_ref) VALUES ('guest-lama-1234567890abcdef', $1), ('guest-kedua-1234567890abcdef', $2)", [first.rows[0].id, second.rows[0].id]);
  const personalSubmission = crypto.randomUUID();
  const directSubmission = crypto.randomUUID();
  await pool.query("INSERT INTO rsvp_responses (guest_ref, attendance_status, guest_count, submitter_name, invitation_source) VALUES ($1,'attending',1,'Guest Lama','personal')", [first.rows[0].id]);
  await pool.query("INSERT INTO rsvp_responses (submission_id, submitter_name, invitation_source, attendance_status, guest_count) VALUES ($1,'Tamu Umum','direct','not_attending',0)", [directSubmission]);
  await pool.query('INSERT INTO rsvp_idempotency (guest_ref, request_key, response) VALUES ($1,$2,$3)', [first.rows[0].id, crypto.randomUUID(), { saved: true }]);
  await pool.query('INSERT INTO direct_rsvp_idempotency (submission_id, request_key, response) VALUES ($1,$2,$3)', [directSubmission, crypto.randomUUID(), { saved: true }]);
  const statuses = ['pending', 'published', 'hidden', 'rejected', 'deleted'];
  for (const [index, status] of statuses.entries()) {
    await pool.query('INSERT INTO guestbook_messages (guest_ref, submission_id, guest_name, message, status, invitation_source) VALUES ($1,$2,$3,$4,$5,$6)', [
      index === 4 ? null : first.rows[0].id, index === 4 ? personalSubmission : null, index === 4 ? 'Tamu Umum' : 'Guest Lama', `Uji reset ${index}`, status, index === 4 ? 'direct' : 'personal'
    ]);
  }
  return { guestIds: [first.rows[0].id, second.rows[0].id], oldToken, oldCode: 'guest-lama-1234567890abcdef', personalSubmission };
}

function makeManager(pool) {
  const server = createPublicInvitationManagerServer({
    secret, publicBaseUrl: 'http://localhost:3000', username: admin,
    passwordHash: hashPassword(password), sessionSecret: crypto.randomBytes(32).toString('hex'), pool
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` })));
}

test('WO-058 reset summary succeeds with infinity8_admin production grants', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async () => {
  const pool = createEventPool(databaseUrl);
  const adminRolePool = {
    async query(sql, values) {
      const client = await pool.connect();
      try {
        await client.query('SET ROLE infinity8_admin');
        return await client.query(sql, values);
      } finally { client.release(); }
    }
  };
  try {
    await pool.query(`GRANT SELECT ON guests, guest_token_claims, invitation_short_links,
      rsvp_responses, guestbook_messages TO infinity8_admin`);
    const denied = await assert.rejects(
      () => adminRolePool.query('SELECT count(*) FROM rsvp_idempotency'),
      (error) => error.code === '42501' && /permission denied for table rsvp_idempotency/u.test(error.message)
    );
    assert.equal(denied, undefined);
    const internalGrants = await pool.query(`SELECT
      has_table_privilege('infinity8_admin', 'rsvp_idempotency', 'SELECT') AS rsvp_select,
      has_table_privilege('infinity8_admin', 'direct_rsvp_idempotency', 'SELECT') AS direct_select`);
    assert.deepEqual(internalGrants.rows[0], { rsvp_select: false, direct_select: false });
    const credentialGrants = await pool.query(`SELECT
      has_table_privilege('infinity8_admin', 'admin_auth_credentials', 'SELECT') AS admin_select,
      has_table_privilege('infinity8_admin', 'admin_auth_credentials', 'INSERT') AS admin_insert,
      has_table_privilege('infinity8_admin', 'admin_auth_credentials', 'UPDATE') AS admin_update,
      has_table_privilege('infinity8_web', 'admin_auth_credentials', 'SELECT') AS web_select,
      has_table_privilege('infinity8_web', 'admin_auth_credentials', 'UPDATE') AS web_update`);
    assert.deepEqual(credentialGrants.rows[0], { admin_select: true, admin_insert: true, admin_update: true, web_select: false, web_update: false });

    let statusCode;
    let body;
    const handled = await handleAdminApi({
      request: { method: 'GET', url: '/api/admin/reset-data/summary', resume() {} },
      response: {},
      pathname: '/api/admin/reset-data/summary',
      pool: adminRolePool,
      session: { id: 'wo058-summary-test-session' },
      auth: {},
      sendJson(_response, status, result) { statusCode = status; body = result; }
    });
    assert.equal(handled, true);
    assert.equal(statusCode, 200);
    assert.equal(Number.isInteger(body.guests), true);
    assert.equal(Number.isInteger(body.rsvp_responses), true);
    assert.equal(Number.isInteger(body.guestbook_messages), true);
    assert.equal(Object.hasOwn(body, 'rsvp_idempotency'), false);
    assert.equal(Object.hasOwn(body, 'direct_rsvp_idempotency'), false);
  } finally { await pool.end(); }
});

async function login(origin) {
  const response = await fetch(`${origin}/api/auth/login`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: admin, password })
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: result.csrfToken };
}

async function postReset(origin, auth, data, headers = {}) {
  return fetch(`${origin}/api/admin/reset-data`, {
    method: 'POST', headers: { Origin: origin, Cookie: auth.cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': auth.csrf, ...headers },
    body: JSON.stringify(data)
  });
}

test('WO-058 invitation reset removes only invitation-linked records, invalidates old tokens and allows a fresh G001', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async () => {
  const pool = createEventPool(databaseUrl);
  try {
    await clearFixture(pool);
    const fixture = await seedFixture(pool);
    const cmsBefore = await pool.query('SELECT draft, published FROM website_content_state WHERE singleton = true');
    const counts = await pool.query("SELECT reset_event_transaction('invitations', $1) AS deleted", [admin]);
    assert.deepEqual(counts.rows[0].deleted, {
      rsvp_idempotency: 1, rsvp_responses: 1, guestbook_messages: 4,
      guest_token_claims: 1, invitation_short_links: 2, guests: 2
    });
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM guests')).rows[0].n, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM invitation_short_links')).rows[0].n, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM invitation_slug_reservations WHERE slug_hash = $1', [slugHash('guest-lama')])).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM rsvp_responses WHERE guest_ref IS NULL")).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM guestbook_messages WHERE guest_ref IS NULL")).rows[0].n, 1);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM direct_rsvp_idempotency')).rows[0].n, 1);
    assert.deepEqual((await pool.query('SELECT draft, published FROM website_content_state WHERE singleton = true')).rows, cmsBefore.rows);
    assert.equal((await resolveInvitation(pool, { token: fixture.oldToken }, secret, now())).valid, false);
    assert.equal((await resolveInvitation(pool, { code: fixture.oldCode }, secret, now())).valid, false);
    assert.equal((await pool.query("SELECT action, target_type, new_state FROM admin_audit_logs WHERE admin_identifier = $1 AND action = 'reset_data'", [admin])).rowCount, 1);

    assert.equal((await guestForToken(pool, fixture.oldToken, secret, now() + 2_000_000)), null);
    assert.equal((await myRsvp(pool, fixture.oldToken, secret, now() + 2_000_000)).statusCode, 403);
    const manager = await makeManager(pool);
    try {
      const auth = await login(manager.origin);
      const generated = await fetch(`${manager.origin}/api/generate`, {
        method: 'POST', headers: { Origin: manager.origin, Cookie: auth.cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': auth.csrf },
        body: JSON.stringify({ guests: [{ guestId: 'G001', guestName: 'Guest Lama' }] })
      });
      assert.equal(generated.status, 200);
      const body = await generated.json();
      assert.equal(body.invitations[0].guestId, 'G001');
      const newCode = new URL(body.invitations[0].invitationUrl).pathname.split('/').at(-1);
      assert.equal(newCode, 'guest-lama-2');
      assert.equal((await resolveInvitation(pool, { code: fixture.oldCode }, secret, now())).valid, false);
      assert.deepEqual(await resolveInvitation(pool, { code: newCode }, secret, now()), { valid: false, guest: null });
      const newRsvp = await submitRsvp(pool, { invitationCode: newCode, submissionId: crypto.randomUUID(), name: 'Tamu Baru', attendance: 'attending', guestCount: 1, message: '', idempotencyKey: crypto.randomUUID() }, secret, now());
      assert.equal(newRsvp.saved, true, JSON.stringify(newRsvp));
    } finally { await new Promise((resolve) => manager.server.close(resolve)); }
  } finally { await clearFixture(pool); await pool.end(); }
});

test('WO-058 RSVP-only, guestbook-only, all and empty resets preserve unrelated tables', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async () => {
  const pool = createEventPool(databaseUrl);
  try {
    await clearFixture(pool);
    let fixture = await seedFixture(pool);
    let result = await pool.query("SELECT reset_event_transaction('rsvp', $1) AS deleted", [admin]);
    assert.equal(result.rows[0].deleted.rsvp_responses, 2);
    assert.equal(result.rows[0].deleted.rsvp_idempotency, 1);
    assert.equal(result.rows[0].deleted.direct_rsvp_idempotency, 1);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM guests')).rows[0].n, 2);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM guestbook_messages')).rows[0].n, 5);

    result = await pool.query("SELECT reset_event_transaction('guestbook', $1) AS deleted", [admin]);
    assert.equal(result.rows[0].deleted.guestbook_messages, 5);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM guests')).rows[0].n, 2);

    await clearFixture(pool);
    fixture = await seedFixture(pool);
    result = await pool.query("SELECT reset_event_transaction('all', $1) AS deleted", [admin]);
    assert.deepEqual(result.rows[0].deleted, {
      rsvp_idempotency: 1, direct_rsvp_idempotency: 1, guestbook_messages: 5,
      rsvp_responses: 2, guest_token_claims: 1, invitation_short_links: 2, guests: 2
    });
    for (const table of ['guests', 'invitation_short_links', 'guest_token_claims', 'rsvp_responses', 'guestbook_messages', 'rsvp_idempotency', 'direct_rsvp_idempotency']) {
      assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, `${table} should be empty`);
    }
    const before = await pool.query("SELECT reset_event_transaction('all', $1) AS deleted", [admin]);
    assert.ok(Object.values(before.rows[0].deleted).every((count) => count === 0));

    const postReset = await submitRsvp(pool, { submissionId: crypto.randomUUID(), name: 'Tamu Baru', attendance: 'attending', guestCount: 1, message: 'Salam sejahtera', idempotencyKey: crypto.randomUUID() }, secret, now());
    assert.deepEqual(postReset, { saved: true, attendance: 'attending', guestCount: 1, publication: 'pending' });
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM rsvp_responses')).rows[0].n, 1);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM guestbook_messages')).rows[0].n, 1);
    assert.deepEqual((await pool.query('SELECT draft, published FROM website_content_state WHERE singleton = true')).rows.length, 1);
    fixture = null;
  } finally { await clearFixture(pool); await pool.end(); }
});

test('WO-058 failed audit write rolls back the reset and the shared advisory lock serializes reset with invite writes', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async () => {
  const pool = createEventPool(databaseUrl);
  const lockClient = await pool.connect();
  try {
    await clearFixture(pool);
    await seedFixture(pool);
    await pool.query(`CREATE OR REPLACE FUNCTION wo058_fail_reset_audit() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN IF NEW.action = 'reset_data' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $f$`);
    await pool.query('CREATE TRIGGER wo058_fail_reset_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION wo058_fail_reset_audit()');
    await assert.rejects(pool.query("SELECT reset_event_transaction('all', $1)", [admin]), /synthetic audit failure/u);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM guests')).rows[0].n, 2);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM invitation_short_links')).rows[0].n, 2);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM guestbook_messages')).rows[0].n, 5);
    await pool.query('DROP TRIGGER wo058_fail_reset_audit ON admin_audit_logs');
    await pool.query('DROP FUNCTION wo058_fail_reset_audit()');

    await lockClient.query('BEGIN');
    await lockClient.query('SELECT pg_advisory_xact_lock(58058, 1)');
    let finished = false;
    const reset = pool.query("SELECT reset_event_transaction('all', $1)", [admin]).then((value) => { finished = true; return value; });
    await new Promise((resolve) => setTimeout(resolve, 75));
    assert.equal(finished, false, 'reset waits for an in-flight invite/RSVP transaction');
    await lockClient.query('COMMIT');
    await reset;
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM guests')).rows[0].n, 0);
  } finally {
    await lockClient.query('ROLLBACK').catch(() => {});
    await pool.query('DROP TRIGGER IF EXISTS wo058_fail_reset_audit ON admin_audit_logs').catch(() => {});
    await pool.query('DROP FUNCTION IF EXISTS wo058_fail_reset_audit()').catch(() => {});
    lockClient.release();
    await clearFixture(pool); await pool.end();
  }
});

test('WO-058 reset API requires authentication, same-origin CSRF, password and exact RESET confirmation', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async (t) => {
  const pool = createEventPool(databaseUrl);
  await clearFixture(pool);
  await seedFixture(pool);
  const cmsBefore = await pool.query('SELECT draft, published FROM website_content_state WHERE singleton = true');
  const { server, origin } = await makeManager(pool);
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); await clearFixture(pool); await pool.end(); });
  const unauthorized = await fetch(`${origin}/api/admin/reset-data`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ category: 'all', confirmation: 'RESET', password }) });
  assert.equal(unauthorized.status, 401);
  const auth = await login(origin);
  const csrf = await postReset(origin, auth, { category: 'all', confirmation: 'RESET', password }, { 'X-CSRF-Token': 'incorrect' });
  assert.equal(csrf.status, 403);
  const wrongPassword = await postReset(origin, auth, { category: 'all', confirmation: 'RESET', password: 'wrong-password-value' });
  assert.equal(wrongPassword.status, 403);
  assert.doesNotMatch(await wrongPassword.text(), /wrong-password-value/u);
  const wrongWord = await postReset(origin, auth, { category: 'all', confirmation: 'reset', password });
  assert.equal(wrongWord.status, 400);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM guests')).rows[0].n, 2);

  const successful = await postReset(origin, auth, { category: 'all', confirmation: 'RESET', password });
  assert.equal(successful.status, 200);
  const body = await successful.json();
  assert.equal(body.reset, true);
  assert.equal(body.deleted.guests, 2);
  assert.equal(body.deleted.rsvp_responses, 2);
  assert.equal(body.deleted.guestbook_messages, 5);
  assert.deepEqual((await pool.query('SELECT draft, published FROM website_content_state WHERE singleton = true')).rows, cmsBefore.rows);
  const dashboard = await fetch(`${origin}/api/admin/dashboard`, { headers: { Cookie: auth.cookie } });
  assert.equal(dashboard.status, 200);
  const stats = await dashboard.json();
  assert.equal(stats.invitations, 0);
  assert.equal(stats.generated_urls, 0);
  assert.equal(stats.attending, 0);
  assert.equal(stats.not_attending, 0);
  assert.equal(stats.messages, 0);
  const exported = await fetch(`${origin}/api/admin/export?type=guests`, { headers: { Cookie: auth.cookie } });
  assert.equal(exported.status, 200);
  assert.doesNotMatch(await exported.text(), /G001|Guest Lama/u);
});
