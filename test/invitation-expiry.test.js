'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createEventPool } = require('../lib/event-db');
const { createPublicInvitationManagerServer } = require('../lib/invitation-manager-public-server');
const { createAppServer } = require('../server');
const { hashPassword } = require('../lib/invitation-manager-auth');
const { resolveInvitation, submitRsvp } = require('../lib/event-public-api');
const { INVITATION_EXPIRY_SETTING, parseWitaExpiry, witaParts } = require('../lib/invitation-expiry');

const databaseUrl = process.env.TEST_DATABASE_URL;
const now = Date.parse('2027-01-02T00:00:00+08:00');
const secret = crypto.randomBytes(32).toString('hex');
const username = 'expiry-admin';
const password = 'synthetic-expiry-password';

test('WITA expiry parser validates wall clock values and converts Bali time to UTC', () => {
  const value = parseWitaExpiry('2027-01-03', '10:15', now);
  assert.equal(new Date(value).toISOString(), '2027-01-03T02:15:00.000Z');
  assert.deepEqual(witaParts(value), { date: '2027-01-03', time: '10:15' });
  assert.throws(() => parseWitaExpiry('2027-02-30', '10:15', now), /valid/u);
  assert.throws(() => parseWitaExpiry('2027-01-01', '10:15', now), /akan datang/u);
});

test('dynamic short URL expiry is persistent, editable, exportable, and blocks expired RSVP',
  { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async () => {
    const pool = createEventPool(databaseUrl);
    const priorSetting = await pool.query('SELECT setting_value FROM event_settings WHERE setting_key = $1', [INVITATION_EXPIRY_SETTING]);
    const oldExpiry = priorSetting.rows[0]?.setting_value;
    const server = createPublicInvitationManagerServer({ pool, secret, publicBaseUrl: 'http://localhost:3000', username,
      passwordHash: hashPassword(password), sessionSecret: crypto.randomBytes(32).toString('hex'), now: () => now });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const request = async (path, method = 'GET', body, cookie, csrf) => {
      const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        ...(method !== 'GET' ? { Origin: origin } : {}) };
      const response = await fetch(origin + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
      const text = await response.text();
      return { response, text, body: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null };
    };
    let publicServer;
    try {
      await pool.query('TRUNCATE rsvp_idempotency, direct_rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guest_token_claims, invitation_short_links, guests CASCADE');
      const login = await request('/api/auth/login', 'POST', { username, password });
      assert.equal(login.response.status, 200);
      const cookie = login.response.headers.get('set-cookie').split(';', 1)[0];
      const csrf = login.body.csrfToken;
      assert.equal((await request('/api/admin/invitation-expiry', 'POST', { date: '2027-01-15', time: '23:59', scope: 'new' }, cookie)).response.status, 403);

      const defaultOnly = await request('/api/admin/invitation-expiry', 'POST', { date: '2027-01-15', time: '23:59', scope: 'new' }, cookie, csrf);
      assert.equal(defaultOnly.response.status, 200);
      const first = await request('/api/generate', 'POST', { guests: [{ guestId: 'G001', guestName: 'Synthetic One' }] }, cookie, csrf);
      assert.equal(first.response.status, 200);
      const oldUrl = first.body.invitations[0].invitationUrl;
      const code1 = new URL(oldUrl).pathname.split('/').at(-1);
      assert.equal(first.body.invitations[0].expiresAt, '2027-01-15T15:59:00.000Z');

      const newOnly = await request('/api/admin/invitation-expiry', 'POST', { date: '2027-02-15', time: '23:59', scope: 'new' }, cookie, csrf);
      assert.equal(newOnly.body.updatedUrlCount, 0);
      const second = await request('/api/generate', 'POST', { guests: [{ guestId: 'G002', guestName: 'Synthetic Two' }] }, cookie, csrf);
      assert.equal(second.response.status, 200);
      const code2 = new URL(second.body.invitations[0].invitationUrl).pathname.split('/').at(-1);
      assert.equal(second.body.invitations[0].expiresAt, '2027-02-15T15:59:00.000Z');

      const shortened = await request('/api/admin/invitation-expiry', 'POST', { date: '2027-01-10', time: '20:00', scope: 'all' }, cookie, csrf);
      assert.equal(shortened.body.updatedUrlCount, 2);
      const list = await request('/api/admin/short-links?limit=100', 'GET', undefined, cookie);
      assert.equal(list.response.status, 200);
      assert.equal(list.body.total, 2);
      assert.ok(list.body.invitations.every((item) => item.url_status === 'active' && item.expires_at === '2027-01-10T12:00:00.000Z'));

      const individual = await request('/api/admin/short-links/expiry', 'POST', { codes: [code1], date: '2027-01-05', time: '10:30', mode: 'replace' }, cookie, csrf);
      assert.equal(individual.body.updatedUrlCount, 1);
      const extend = await request('/api/admin/short-links/expiry', 'POST', { codes: [code1, code2], date: '2027-03-01', time: '09:00', mode: 'extend' }, cookie, csrf);
      assert.equal(extend.body.updatedUrlCount, 2);
      const rejectShortenAsExtend = await request('/api/admin/short-links/expiry', 'POST', { codes: [code1], date: '2027-02-01', time: '09:00', mode: 'extend' }, cookie, csrf);
      assert.equal(rejectShortenAsExtend.response.status, 409);

      publicServer = createAppServer({ pool, secret, now: () => now });
      await new Promise((resolve) => publicServer.listen(0, '127.0.0.1', resolve));
      const publicOrigin = `http://127.0.0.1:${publicServer.address().port}`;
      const live = await fetch(`${publicOrigin}/u/${code1}`);
      assert.equal(live.status, 200);
      assert.match(await live.text(), /Synthetic One/u);
      assert.deepEqual(await resolveInvitation(pool, { code: code1 }, secret, now), { valid: true, guest: { name: 'Synthetic One' } });

      const expireNow = await request('/api/admin/short-links/expiry', 'POST', { codes: [code1], date: '2027-01-02', time: '00:00', mode: 'replace' }, cookie, csrf);
      assert.equal(expireNow.body.updatedUrlCount, 1);
      const expiredPage = await fetch(`${publicOrigin}/u/${code1}`);
      assert.equal(expiredPage.status, 410);
      assert.match(await expiredPage.text(), /Undangan Telah Berakhir/u);
      assert.deepEqual(await resolveInvitation(pool, { code: code1 }, secret, now), { valid: false, guest: null, expired: true });
      const rsvp = await submitRsvp(pool, { invitationCode: code1, submissionId: crypto.randomUUID(), name: 'Synthetic One',
        attendance: 'attending', guestCount: 1, message: 'Synthetic message', idempotencyKey: crypto.randomUUID() }, secret, now);
      assert.equal(rsvp.statusCode, 403);

      const recovered = await request('/api/admin/short-links/expiry', 'POST', { codes: [code1], date: '2027-04-01', time: '12:00', mode: 'replace' }, cookie, csrf);
      assert.equal(recovered.body.updatedUrlCount, 1);
      const sameUrlAgain = await fetch(`${publicOrigin}/u/${code1}`);
      assert.equal(sameUrlAgain.status, 200);
      assert.match(await sameUrlAgain.text(), /Synthetic One/u);
      assert.equal((await pool.query('SELECT code FROM invitation_short_links WHERE code = $1', [code1])).rows[0].code, code1);

      const csv = await request('/api/admin/export?type=guests', 'GET', undefined, cookie);
      assert.equal(csv.response.status, 200);
      assert.match(csv.text, /expires_at/u);
      assert.match(csv.text, /url_status/u);
      assert.match(csv.text, new RegExp(`/u/${code1.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u'));

      await pool.query('DELETE FROM invitation_short_links WHERE code = $1', [code1]);
      assert.equal((await fetch(`${publicOrigin}/u/${code1}`)).status, 404);
      const cannotReactivateDeleted = await request('/api/admin/short-links/expiry', 'POST', { codes: [code1], date: '2027-05-01', time: '12:00', mode: 'replace' }, cookie, csrf);
      assert.equal(cannotReactivateDeleted.response.status, 409);
      const audit = await pool.query("SELECT count(*)::int AS count FROM admin_audit_logs WHERE action IN ('invitation_expiry_default_update','invitation_expiry_url_update')");
      assert.ok(audit.rows[0].count >= 5);
    } finally {
      if (publicServer) await new Promise((resolve) => publicServer.close(resolve));
      await new Promise((resolve) => server.close(resolve));
      await pool.query('TRUNCATE rsvp_idempotency, direct_rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guest_token_claims, invitation_short_links, guests CASCADE');
      if (oldExpiry !== undefined) await pool.query('UPDATE event_settings SET setting_value = $2 WHERE setting_key = $1', [INVITATION_EXPIRY_SETTING, oldExpiry]);
      await pool.end();
    }
  });
