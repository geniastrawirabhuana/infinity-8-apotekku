'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createEventPool } = require('../lib/event-db');
const { issueInvitation, issueInvitationV1, validateInvitationClaims, validateInvitationToken } = require('../lib/invitations');
const { myRsvp, publicMessages, rsvpAvailability, submitRsvp, tokenDigest } = require('../lib/event-public-api');
const { moderate, safeCsvCell } = require('../lib/event-admin-api');
const { createAppServer } = require('../server');

const databaseUrl = process.env.TEST_DATABASE_URL;
const now = Date.UTC(2026, 11, 3, 12);
const secret = crypto.randomBytes(32).toString('hex');

test('WO-063 stores configured attendance counts 1, 5, 10 and 25 and enforces status rules', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async () => {
  const pool = createEventPool(databaseUrl);
  try {
    await pool.query('TRUNCATE direct_rsvp_idempotency, rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guest_token_claims, guests RESTART IDENTITY CASCADE');
    for (const guestCount of [1, 5, 10, 25]) {
      const result = await submitRsvp(pool, {
        submissionId: crypto.randomUUID(), name: `Tamu ${guestCount}`, attendance: 'attending', guestCount,
        message: '', idempotencyKey: crypto.randomUUID()
      }, secret, now);
      assert.equal(result.saved, true);
      assert.equal(result.guestCount, guestCount);
    }
    assert.deepEqual((await pool.query('SELECT guest_count FROM rsvp_responses ORDER BY guest_count')).rows.map((row) => row.guest_count), [1, 5, 10, 25]);
    const base = { name: 'Tidak Valid', message: '' };
    assert.equal((await submitRsvp(pool, { ...base, submissionId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(), attendance: 'attending', guestCount: 0 }, secret, now)).statusCode, 400);
    assert.equal((await submitRsvp(pool, { ...base, submissionId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(), attendance: 'attending', guestCount: 1.5 }, secret, now)).statusCode, 400);
    assert.equal((await submitRsvp(pool, { ...base, submissionId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(), attendance: 'not_attending', guestCount: 1 }, secret, now)).statusCode, 400);
  } finally {
    await pool.query('TRUNCATE direct_rsvp_idempotency, rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guest_token_claims, guests RESTART IDENTITY CASCADE');
    await pool.end();
  }
});

test('WO-071 personal invitations permit one RSVP and an idempotent first-request retry', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async () => {
  const pool = createEventPool(databaseUrl);
  try {
    await pool.query('TRUNCATE direct_rsvp_idempotency, rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guest_token_claims, guests RESTART IDENTITY CASCADE');
    const token = issueInvitation({ guestId: 'SHARED01', guestName: 'Undangan Bersama' }, secret, now);
    const guest = await pool.query('INSERT INTO guests (guest_id, guest_name, token_digest) VALUES ($1, $2, $3) RETURNING id', ['SHARED01', 'Undangan Bersama', tokenDigest(token)]);
    const submissionA = crypto.randomUUID();
    const submissionB = crypto.randomUUID();
    const retryKey = crypto.randomUUID();
    const body = { token, submissionId: submissionA, name: 'Tamu A', attendance: 'attending', guestCount: 1, message: 'Ucapan satu', idempotencyKey: retryKey };
    assert.equal((await rsvpAvailability(pool, { token }, secret, now)).available, true);
    const first = await submitRsvp(pool, body, secret, now);
    assert.equal(first.saved, true);
    assert.deepEqual(await submitRsvp(pool, body, secret, now), first);
    assert.deepEqual(await rsvpAvailability(pool, { token }, secret, now), { available: false });
    const changedName = await submitRsvp(pool, { ...body, name: 'Nama Berbeda' }, secret, now);
    assert.equal(changedName.statusCode, 409); assert.equal(changedName.code, 'RSVP_ALREADY_SUBMITTED');
    const changedAttendance = await submitRsvp(pool, { ...body, submissionId: submissionB, idempotencyKey: crypto.randomUUID(), attendance: 'not_attending', guestCount: 0, message: 'Ucapan dua' }, secret, now);
    assert.equal(changedAttendance.statusCode, 409); assert.equal(changedAttendance.code, 'RSVP_ALREADY_SUBMITTED');
    const concurrentBodies = [0, 1].map((index) => ({ token, submissionId: crypto.randomUUID(), name: `Tamu bersamaan ${index}`, attendance: 'not_attending', guestCount: 0, message: '', idempotencyKey: crypto.randomUUID() }));
    const concurrent = await Promise.all(concurrentBodies.map((item) => submitRsvp(pool, item, secret, now)));
    assert.equal(concurrent.filter((result) => result.code === 'RSVP_ALREADY_SUBMITTED').length, 2);
    assert.equal((await myRsvp(pool, token, secret, now)).attendance, 'attending');
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM rsvp_responses WHERE guest_ref = $1', [guest.rows[0].id])).rows[0].count, 1);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM guestbook_messages WHERE guest_ref = $1', [guest.rows[0].id])).rows[0].count, 1);
    const raceToken = issueInvitation({ guestId: 'RACE001', guestName: 'Undangan balapan' }, secret, now);
    const raceGuest = await pool.query('INSERT INTO guests (guest_id, guest_name, token_digest) VALUES ($1, $2, $3) RETURNING id', ['RACE001', 'Undangan balapan', tokenDigest(raceToken)]);
    const alias = 'undangan-balapan-test';
    await pool.query('INSERT INTO invitation_short_links (code, guest_ref, is_name_slug, expires_at) VALUES ($1, $2, true, to_timestamp($3 / 1000.0))', [alias, raceGuest.rows[0].id, now + 86_400_000]);
    const racingBodies = [
      { token: raceToken, submissionId: crypto.randomUUID(), name: 'Tamu race A', attendance: 'attending', guestCount: 2, message: 'Race A', idempotencyKey: crypto.randomUUID() },
      { invitationCode: alias, submissionId: crypto.randomUUID(), name: 'Tamu race B', attendance: 'not_attending', guestCount: 0, message: 'Race B', idempotencyKey: crypto.randomUUID() }
    ];
    const racing = await Promise.all(racingBodies.map((item) => submitRsvp(pool, item, secret, now)));
    assert.equal(racing.filter((item) => item.saved).length, 1);
    assert.equal(racing.filter((item) => item.code === 'RSVP_ALREADY_SUBMITTED').length, 1);
    assert.deepEqual(await rsvpAvailability(pool, { code: alias }, secret, now), { available: false });
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM rsvp_responses WHERE guest_ref = $1', [raceGuest.rows[0].id])).rows[0].count, 1);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM guestbook_messages WHERE guest_ref = $1', [raceGuest.rows[0].id])).rows[0].count, 1);
    const publicServer = createAppServer({ pool, secret, now: () => now });
    await new Promise((resolve) => publicServer.listen(0, '127.0.0.1', resolve));
    try {
      const base = `http://127.0.0.1:${publicServer.address().port}`;
      const status = await fetch(`${base}/api/rsvp/status?code=${alias}`);
      assert.deepEqual(await status.json(), { available: false });
      const rejected = await fetch(`${base}/api/rsvp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...racingBodies[0], token: raceToken, name: 'Attempt after use', idempotencyKey: crypto.randomUUID() }) });
      assert.equal(rejected.status, 409);
      assert.equal((await rejected.json()).code, 'RSVP_ALREADY_SUBMITTED');
    } finally { await new Promise((resolve) => publicServer.close(resolve)); }
  } finally {
    await pool.query('TRUNCATE direct_rsvp_idempotency, rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guest_token_claims, guests RESTART IDENTITY CASCADE');
    await pool.end();
  }
});

test('WO-044 database RSVP, publication, moderation, pagination and persistence', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async () => {
  const pool = createEventPool(databaseUrl);
  try {
    await pool.query('TRUNCATE rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guests RESTART IDENTITY CASCADE');
    const guestId = 'TEST001';
    const guestName = 'Perusahaan 東京 <script>uji</script>';
    const token = issueInvitation({ guestId, guestName }, secret, now);
    const v1 = issueInvitationV1({ guestId, guestName }, secret, now);
    assert.deepEqual(validateInvitationToken(token, secret, now), { valid: true, guest: { name: guestName } });
    assert.equal(validateInvitationClaims(v1, secret, now).guest.id, guestId);
    const inserted = await pool.query('INSERT INTO guests (guest_id, guest_name, token_digest) VALUES ($1, $2, $3) RETURNING id', [guestId, guestName, tokenDigest(token)]);
    const guestRef = inserted.rows[0].id;
    assert.equal((await myRsvp(pool, token, secret, now)).attendance, null);
    assert.equal((await myRsvp(pool, v1, secret, now)).statusCode, 403);
    const key = crypto.randomUUID();
    const first = await submitRsvp(pool, { token, attendance: 'attending', guestCount: 2, message: 'Semoga sukses!', idempotencyKey: key }, secret, now);
    assert.deepEqual(first, { saved: true, attendance: 'attending', guestCount: 2, publication: 'pending' });
    assert.deepEqual(await submitRsvp(pool, { token, attendance: 'attending', guestCount: 2, message: 'Semoga sukses!', idempotencyKey: key }, secret, now), first);
    assert.equal((await submitRsvp(pool, { token, attendance: 'not_attending', guestCount: 0, message: '', idempotencyKey: key }, secret, now)).statusCode, 409);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM guestbook_messages')).rows[0].count, 1);
    assert.equal((await publicMessages(pool)).messages.length, 0);
    assert.equal((await myRsvp(pool, token, secret, now)).attendance, 'attending');
    const secondToken = issueInvitation({ guestId: 'TEST002', guestName: 'Undangan kedua' }, secret, now);
    await pool.query('INSERT INTO guests (guest_id, guest_name, token_digest) VALUES ($1, $2, $3)', ['TEST002', 'Undangan kedua', tokenDigest(secondToken)]);
    const secondResult = await submitRsvp(pool, { token: secondToken, attendance: 'not_attending', guestCount: 0, message: '', idempotencyKey: crypto.randomUUID() }, secret, now);
    assert.equal(secondResult.saved, true, JSON.stringify(secondResult));
    assert.equal((await rsvpAvailability(pool, { token: secondToken }, secret, now)).available, false);
    assert.equal((await myRsvp(pool, token, secret, now)).attendance, 'attending');
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM rsvp_responses')).rows[0].count, 2);
    const pendingId = (await pool.query('SELECT id FROM guestbook_messages LIMIT 1')).rows[0].id;
    assert.equal((await moderate(pool, 'test-admin', pendingId, 'published')).updated, true);
    assert.equal((await publicMessages(pool)).messages[0].message, 'Semoga sukses!');
    assert.equal((await moderate(pool, 'test-admin', pendingId, 'hidden')).status, 'hidden');
    assert.equal((await publicMessages(pool)).messages.length, 0);
    assert.equal((await moderate(pool, 'test-admin', pendingId, 'deleted')).status, 'deleted');
    assert.equal((await moderate(pool, 'test-admin', pendingId, 'pending')).status, 'pending');
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM admin_audit_logs')).rows[0].count, 4);
    await pool.query("UPDATE event_settings SET setting_value = 'auto' WHERE setting_key = 'publication_mode'");
    const auto = await submitRsvp(pool, { submissionId: crypto.randomUUID(), name: 'RSVP umum otomatis', attendance: 'attending', guestCount: 1, message: 'Doa kedua', idempotencyKey: crypto.randomUUID() }, secret, now);
    assert.equal(auto.publication, 'published');
    assert.equal((await publicMessages(pool)).messages.length, 1);
    const concurrentKey = crypto.randomUUID();
    const concurrentBody = { submissionId: crypto.randomUUID(), name: 'RSVP umum bersamaan', attendance: 'attending', guestCount: 1, message: 'Doa ketiga', idempotencyKey: concurrentKey };
    const concurrent = await Promise.all([submitRsvp(pool, concurrentBody, secret, now), submitRsvp(pool, concurrentBody, secret, now)]);
    assert.deepEqual(concurrent[0], concurrent[1]);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM guestbook_messages WHERE message = 'Doa ketiga'")).rows[0].count, 1);
    assert.equal((await submitRsvp(pool, { token, attendance: 'not_attending', guestCount: 0, message: 'Doa keempat', idempotencyKey: crypto.randomUUID() }, secret, now)).code, 'RSVP_ALREADY_SUBMITTED');
    await pool.query("UPDATE event_settings SET setting_value = 'false' WHERE setting_key = 'guestbook_enabled'");
    assert.equal((await submitRsvp(pool, { submissionId: crypto.randomUUID(), name: 'RSVP umum tanpa ucapan', attendance: 'not_attending', guestCount: 0, message: '', idempotencyKey: crypto.randomUUID() }, secret, now)).saved, true);
    assert.equal((await submitRsvp(pool, { submissionId: crypto.randomUUID(), name: 'RSVP umum invalid', attendance: 'attending', guestCount: 1, message: 'blocked', idempotencyKey: crypto.randomUUID() }, secret, now)).statusCode, 400);
    assert.equal((await submitRsvp(pool, { token: 'v2.invalid', attendance: 'attending', guestCount: 1, message: '', idempotencyKey: crypto.randomUUID() }, secret, now)).statusCode, 403);
    await pool.query("UPDATE event_settings SET setting_value = 'true' WHERE setting_key = 'guestbook_enabled'");
    const rows = Array.from({ length: 450 }, (_, index) => [guestRef, guestName, `Ucapan sintetis ${index}`, 'published']);
    for (const batch of Array.from({ length: 9 }, (_, index) => rows.slice(index * 50, index * 50 + 50))) {
      const placeholders = batch.map((_, index) => `($${index * 4 + 1},$${index * 4 + 2},$${index * 4 + 3},$${index * 4 + 4})`).join(',');
      await pool.query(`INSERT INTO guestbook_messages (guest_ref, guest_name, message, status) VALUES ${placeholders}`, batch.flat());
    }
    let cursor = null;
    const seen = new Set();
    do {
      const page = await publicMessages(pool, cursor);
      assert.ok(page.messages.length <= 5);
      page.messages.forEach((item) => { assert.ok(!seen.has(item.id)); seen.add(item.id); });
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(seen.size, 452);
    assert.equal(safeCsvCell('=HYPERLINK("bad")').startsWith('"\''), true);
    const otherPool = createEventPool(databaseUrl);
    try { assert.equal((await myRsvp(otherPool, token, secret, now)).attendance, 'attending'); }
    finally { await otherPool.end(); }
  } finally {
    await pool.query('TRUNCATE rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guests RESTART IDENTITY CASCADE');
    await pool.query("UPDATE event_settings SET setting_value = 'manual' WHERE setting_key = 'publication_mode'");
    await pool.query("UPDATE event_settings SET setting_value = 'true' WHERE setting_key = 'guestbook_enabled'");
    await pool.end();
  }
});
