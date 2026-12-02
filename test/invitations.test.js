'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { randomBytes } = require('node:crypto');
const { createAppServer } = require('../server');
const { EVENT_EXPIRY_MS, issueInvitation, sealPayload, validateInvitationToken } = require('../lib/invitations');
const { invitationBaseUrl, parseCsv } = require('../scripts/generate-invitations');

const SECRET = randomBytes(32).toString('hex');
const NOW = Date.parse('2026-12-02T12:00:00+08:00');
const guest = { guestId: 'G-001', guestName: 'PT Sejahtera Abadi' };
const validToken = () => issueInvitation(guest, SECRET, NOW);

test('token valid returns only the guest name and supports Unicode', () => {
  const token = issueInvitation({ guestId: 'UNICODE', guestName: '株式会社 青葉 — 東京' }, SECRET, NOW);
  assert.deepEqual(validateInvitationToken(token, SECRET, NOW), { valid: true, guest: { name: '株式会社 青葉 — 東京' } });
  assert.equal(token.includes('株式会社'), false);
  assert.equal(token.includes('青葉'), false);
});

test('each issuance uses a fresh random IV and produces a unique opaque URL token', () => {
  const first = issueInvitation(guest, SECRET, NOW);
  const second = issueInvitation(guest, SECRET, NOW);
  assert.notEqual(first, second);
  assert.notEqual(first.split('.')[1], second.split('.')[1]);
});

test('malformed, tampered, random, empty, and unknown-version tokens are rejected', () => {
  const token = validToken();
  const parts = token.split('.');
  const altered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -1)}${parts[2].endsWith('A') ? 'B' : 'A'}.${parts[3]}`;
  assert.equal(validateInvitationToken('', SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken('random-token', SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken(`${token}.extra`, SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken(altered, SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken('v2.' + parts.slice(1).join('.'), SECRET, NOW).valid, false);
});

test('expired token and expiry policy mismatch are rejected', () => {
  const expiredToken = sealPayload({ version: 1, guestId: 'G-OLD', guestName: 'Guest', issuedAt: NOW, expiresAt: NOW + 1000 }, SECRET);
  const correctExpiryButExpired = sealPayload({ version: 1, guestId: 'G-OLD', guestName: 'Guest', issuedAt: NOW, expiresAt: EVENT_EXPIRY_MS }, SECRET);
  assert.equal(validateInvitationToken(expiredToken, SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken(correctExpiryButExpired, SECRET, EVENT_EXPIRY_MS).valid, false);
});

test('unknown payload versions, malformed JSON, invalid timestamps and claims are rejected', () => {
  const payloads = [
    { version: 2, guestId: 'G', guestName: 'Guest', issuedAt: NOW, expiresAt: EVENT_EXPIRY_MS },
    Buffer.from('{not-json'),
    { version: 1, guestId: '', guestName: 'Guest', issuedAt: NOW, expiresAt: EVENT_EXPIRY_MS },
    { version: 1, guestId: 'G', guestName: 'Guest', issuedAt: NOW + 6 * 60 * 1000, expiresAt: EVENT_EXPIRY_MS },
    { version: 1, guestId: 'G', guestName: '   ', issuedAt: NOW, expiresAt: EVENT_EXPIRY_MS }
  ];
  for (const payload of payloads) assert.equal(validateInvitationToken(sealPayload(payload, SECRET), SECRET, NOW).valid, false);
});

test('CSV parser supports quoted commas, quotes, CRLF and Unicode', () => {
  assert.deepEqual(parseCsv('\uFEFFguestId,guestName\r\nG001,"PT Sejahtera, \"\"Abadi\"\" — 東京"\r\n'), [
    ['guestId', 'guestName'],
    ['G001', 'PT Sejahtera, "Abadi" — 東京']
  ]);
  assert.throws(() => parseCsv('guestId,guestName\nG1,"broken'), /unterminated/);
});

test('generator requires a safe HTTPS base URL', () => {
  assert.equal(invitationBaseUrl('https://infinity-8-apotekku.up.railway.app'), 'https://infinity-8-apotekku.up.railway.app');
  assert.throws(() => invitationBaseUrl('http://example.com'), /HTTPS/);
  assert.throws(() => invitationBaseUrl('https://example.com/?tamu=plaintext'), /without credentials, query, or fragment/);
});

test('resolve API handles valid/invalid requests, no-store, rate limit, size cap, and static file allowlist', async (t) => {
  const server = createAppServer({ secret: SECRET, now: () => NOW, rateLimit: { limit: 5, windowMs: 60_000 } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const health = await fetch(`${origin}/healthz`);
  assert.equal(health.status, 200);
  assert.equal(await health.text(), 'ok');
  assert.match(health.headers.get('cache-control'), /no-store/);
  assert.equal((await fetch(`${origin}/healthz`, { method: 'POST' })).status, 405);
  const post = (body) => fetch(`${origin}/api/invitations/resolve`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body
  });
  const ok = await post(JSON.stringify({ token: validToken() }));
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('cache-control'), /no-store/);
  assert.equal(ok.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  assert.match(ok.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.deepEqual(await ok.json(), { valid: true, guest: { name: guest.guestName } });
  assert.deepEqual(await (await post(JSON.stringify({ token: 'tampered' }))).json(), { valid: false, guest: null });
  assert.equal((await post('{broken')).status, 400);
  assert.equal((await post(JSON.stringify({ token: 'x'.repeat(9000) }))).status, 413);
  assert.equal((await fetch(`${origin}/api/invitations/resolve`, { method: 'POST', body: 'token=abc' })).status, 415);
  assert.equal((await fetch(`${origin}/server.js`)).status, 404);
  assert.equal((await fetch(`${origin}/manager/manager.js`)).status, 404);
  assert.equal((await fetch(`${origin}/`)).status, 200);
  assert.equal((await post(JSON.stringify({ token: 'rate-check' }))).status, 429);
});

test('public website remains available without a token secret and unresolved tokens use the general invite', async (t) => {
  const server = createAppServer({ secret: '' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(origin)).status, 200);
  const response = await fetch(`${origin}/api/invitations/resolve`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: validToken() })
  });
  assert.deepEqual(await response.json(), { valid: false, guest: null });
});

test('frontend never reads plaintext guest parameters or stores identities and uses textContent', async () => {
  const source = await fs.readFile(require.resolve('../app.js'), 'utf8');
  const html = await fs.readFile(require.resolve('../index.html'), 'utf8');
  assert.match(source, /safeSearchParams\.delete\('tamu'\)/);
  assert.match(source, /fetch\('\/api\/invitations\/resolve'/);
  assert.match(source, /target\.textContent = name/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|\.innerHTML\s*=/);
  assert.doesNotMatch(source, /INVITATION_TOKEN_SECRET|guestName\s*=\s*new URLSearchParams/);
  assert.doesNotMatch(html, /[?&]tamu=/);
});
