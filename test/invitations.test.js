'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { randomBytes } = require('node:crypto');
const { createAppServer } = require('../server');
const { EVENT_EXPIRY_MS, issueInvitation, issueInvitationV1, sealCompactPayload, sealPayload, validateInvitationToken } = require('../lib/invitations');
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
  assert.match(first, /^v2\.[A-Za-z\d_-]+$/u);
  assert.notEqual(first.split('.')[1].slice(0, 16), second.split('.')[1].slice(0, 16));
});

test('V1 links remain valid with the same secret while newly issued links use V2', () => {
  const oldToken = issueInvitationV1(guest, SECRET, NOW);
  const compactToken = issueInvitation(guest, SECRET, NOW);
  assert.match(oldToken, /^v1\./u);
  assert.match(compactToken, /^v2\./u);
  assert.deepEqual(validateInvitationToken(oldToken, SECRET, NOW), { valid: true, guest: { name: guest.guestName } });
  assert.deepEqual(validateInvitationToken(compactToken, SECRET, NOW), { valid: true, guest: { name: guest.guestName } });
});

test('V2 tampering, malformed payloads, invalid authentication tags, and unknown versions are rejected', () => {
  const token = validToken();
  const [version, encoded] = token.split('.');
  const packed = Buffer.from(encoded, 'base64url');
  const changedCiphertext = Buffer.from(packed);
  changedCiphertext[12] ^= 1;
  const changedTag = Buffer.from(packed);
  changedTag[changedTag.length - 1] ^= 1;
  assert.equal(validateInvitationToken('', SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken('random-token', SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken(`${token}.extra`, SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken(`${version}.${changedCiphertext.toString('base64url')}`, SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken(`${version}.${changedTag.toString('base64url')}`, SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken('v2.abcd', SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken(`v99.${encoded}`, SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken(sealCompactPayload(Buffer.alloc(18, 0), SECRET), SECRET, NOW).valid, false);
  const invalidUtf8 = Buffer.alloc(20);
  invalidUtf8[0] = 2;
  invalidUtf8.writeUInt16BE(1, 1);
  invalidUtf8.writeUInt16BE(1, 3);
  invalidUtf8[18] = 0xff;
  invalidUtf8[19] = 0xff;
  assert.equal(validateInvitationToken(sealCompactPayload(invalidUtf8, SECRET), SECRET, NOW).valid, false);
});

test('expired token and expiry policy mismatch are rejected', () => {
  const expiredToken = sealPayload({ version: 1, guestId: 'G-OLD', guestName: 'Guest', issuedAt: NOW, expiresAt: NOW + 1000 }, SECRET);
  const correctExpiryButExpired = sealPayload({ version: 1, guestId: 'G-OLD', guestName: 'Guest', issuedAt: NOW, expiresAt: EVENT_EXPIRY_MS }, SECRET);
  const expiredV2 = sealCompactPayload({ version: 2, guestId: 'G-OLD', guestName: 'Guest', issuedAt: NOW, expiresAt: EVENT_EXPIRY_MS }, SECRET);
  assert.equal(validateInvitationToken(expiredToken, SECRET, NOW).valid, false);
  assert.equal(validateInvitationToken(correctExpiryButExpired, SECRET, EVENT_EXPIRY_MS).valid, false);
  assert.equal(validateInvitationToken(expiredV2, SECRET, EVENT_EXPIRY_MS).valid, false);
});

test('new V2 tokens honor a configurable embedded expiry after the legacy cutoff', () => {
  const issuedAt = Date.parse('2027-01-02T12:00:00+08:00');
  const expiresAt = Date.parse('2027-01-10T12:00:00+08:00');
  const token = issueInvitation(guest, SECRET, issuedAt, expiresAt);
  assert.equal(validateInvitationToken(token, SECRET, issuedAt).valid, true);
  const expired = require('../lib/invitations').validateInvitationClaims(token, SECRET, expiresAt);
  assert.deepEqual(expired, { valid: false, guest: null, expired: true });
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
  assert.equal((await fetch(`${origin}/api/auth/session`)).status, 404);
  assert.equal((await fetch(`${origin}/api/auth/login`, { method: 'POST', body: '{}' })).status, 405);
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

test('legacy personal names are not replaced by a general guest label while token validation is pending', async () => {
  const source = await fs.readFile(require.resolve('../app.js'), 'utf8');
  const html = await fs.readFile(require.resolve('../index.html'), 'utf8');
  assert.match(source, /const controller = new AbortController\(\)/u);
  assert.match(source, /controller\.abort\(\)/u);
  assert.doesNotMatch(source, /if \(!resolvedGuest\)\s*\{\s*setGuestName\('Tamu Undangan'\)/u);
  assert.match(html, /id="invitation-resolution-status"[^>]*aria-live="polite"/u);
});

test('RSVP frontend remains usable when randomUUID and modern Intl date styles are unavailable', async () => {
  const source = await fs.readFile(require.resolve('../app.js'), 'utf8');
  const html = await fs.readFile(require.resolve('../index.html'), 'utf8');
  assert.match(source, /function createClientUuid\(\)/);
  assert.match(source, /typeof secureCrypto\.randomUUID === 'function'/);
  assert.match(source, /secureCrypto\.getRandomValues\(bytes\)/);
  assert.match(source, /catch \{\s*guestbookTimeFormatter = new Intl\.DateTimeFormat/s);
  assert.match(source, /void loadGuestbookConfig\(\);/);
  assert.doesNotMatch(source, /(?:let|const) (?:idempotencyKey|submissionId) = crypto\.randomUUID\(\)/);
  assert.match(html, /id="rsvp-submit"[\s\S]*id="rsvp-status"/);
  assert.match(html, /app\.js\?v=wo0\d{2}-[a-z0-9-]+/u);
});

test('administrator assets are cache-busted and dashboard has an Intl fallback', async () => {
  const html = await fs.readFile(require.resolve('../manager/index.html'), 'utf8');
  const dashboard = await fs.readFile(require.resolve('../manager/dashboard.js'), 'utf8');
  const css = await fs.readFile(require.resolve('../manager/manager.css'), 'utf8');
  for (const asset of ['manager.css', 'manager.js', 'dashboard.js']) {
    assert.match(html, new RegExp(`${asset.replace('.', '\\.')}\\?v=wo0\\d{2}-[a-z0-9-]+`, 'u'));
  }
  assert.match(html, /manager-core\.js\?v=wo062-[a-z0-9-]+/);
  assert.match(html, /<form id="login-form"[^>]*method="post"[^>]*action="\/admin\/api\/auth\/login"/u);
  assert.match(html, /<fieldset id="login-fields" disabled>/u);
  assert.match(html, /type="submit" disabled>Masuk ke dashboard/u);
  const managerScript = await fs.readFile(require.resolve('../manager/manager.js'), 'utf8');
  assert.match(managerScript, /loginFields\.disabled = false;\s*loginForm\.querySelector\('button\[type="submit"\]'\)\.disabled = false;[\s\S]*loginForm\.dataset\.authReady = 'true'/u);
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important\s*;?\s*\}/u);
  assert.match(html, /id="auth-checking"[\s\S]*id="login-panel"[\s\S]*id="manager-content"/u);
  assert.match(html, /class="login-logo" src="\/assets\/logo\/logo\.png"/u);
  assert.doesNotMatch(css, /filter:\s*brightness\(0\)\s*invert\(1\)/u);
  for (const view of ['overview', 'invitations', 'guests', 'rsvp', 'messages', 'exports', 'website-content', 'settings', 'audit', 'password']) {
    assert.match(html, new RegExp(`data-admin-view="${view}"`, 'u'));
  }
  assert.ok(html.indexOf('data-admin-view="password"') > html.indexOf('data-admin-view="audit"'));
  assert.match(html, /id="admin-password-form"[\s\S]*autocomplete="new-password"[\s\S]*id="admin-password-status"/u);
  assert.match(dashboard, /api\/admin\/change-password/u);
  assert.match(dashboard, /catch \{\s*dateFormatter = new Intl\.DateTimeFormat/s);
});
