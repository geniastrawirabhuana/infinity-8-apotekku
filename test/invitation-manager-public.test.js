'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { configuredPublicOrigin, createPublicInvitationManagerServer } = require('../lib/invitation-manager-public-server');
const { hashPassword, parsePasswordHash } = require('../lib/invitation-manager-auth');
const { validateInvitationToken } = require('../lib/invitations');

const secret = 'ab'.repeat(32);
const username = 'committee-admin';
const password = 'test-only-password-never-production';
const passwordHash = hashPassword(password);
const sessionSecret = 'cd'.repeat(32);
const now = Date.UTC(2026, 11, 3, 0, 0, 0);
const origin = 'https://manager.test.up.railway.app';

test('public invitation origin requires HTTPS in production and an explicit private LAN origin in development', () => {
  assert.equal(configuredPublicOrigin('http://localhost:3000', '', false), 'http://localhost:3000');
  assert.equal(configuredPublicOrigin('http://192.168.1.12:3000', 'http://192.168.1.12:3000', false), 'http://192.168.1.12:3000');
  for (const value of ['http://192.168.1.13:3000', 'http://8.8.8.8:3000', 'http://192.168.1.12:3001', 'http://user@192.168.1.12:3000', 'https://example.com/path']) {
    assert.equal(configuredPublicOrigin(value, 'http://192.168.1.12:3000', false), '');
  }
  assert.equal(configuredPublicOrigin('http://localhost:3000', 'http://localhost:3000', true), '');
  assert.equal(configuredPublicOrigin('http://192.168.1.12:3000', 'http://192.168.1.12:3000', true), '');
  assert.equal(configuredPublicOrigin('https://example.com', '', true), 'https://example.com');
});

function launch(options = {}) {
  const server = createPublicInvitationManagerServer({
    secret,
    publicBaseUrl: 'https://infinity-8-apotekku-web-production.up.railway.app',
    username,
    passwordHash,
    sessionSecret,
    now: () => now,
    allowUnregisteredGeneration: true,
    ...options
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve({ server, port: server.address().port, close: () => new Promise((done) => server.close(done)) });
    });
  });
}

function request(port, pathname, { method = 'GET', body, cookie, csrf, headers = {} } = {}) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: pathname,
      method,
      headers: {
        Host: 'manager.test.up.railway.app',
        Origin: origin,
        'X-Forwarded-Proto': 'https',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        ...headers
      }
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        text: Buffer.concat(chunks).toString('utf8'),
        json() { return this.text ? JSON.parse(this.text) : null; }
      }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('public manager enforces login, secure cookie, CSRF and logout, then generates 150 V2 invitations', async (t) => {
  const app = await launch();
  t.after(app.close);

  const unauthenticated = await request(app.port, '/api/status');
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.headers['cache-control'].includes('no-store'), true);

  const invalidLogin = await request(app.port, '/api/auth/login', { method: 'POST', body: { username, password: 'wrong-password' } });
  assert.equal(invalidLogin.status, 401);
  assert.deepEqual(invalidLogin.json(), { error: 'Kredensial tidak valid.' });
  assert.equal(invalidLogin.headers['set-cookie'], undefined);

  const login = await request(app.port, '/api/auth/login', { method: 'POST', body: { username, password } });
  assert.equal(login.status, 200);
  const cookieHeader = login.headers['set-cookie'][0];
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.match(cookieHeader, new RegExp(flag, 'iu'));
  assert.match(cookieHeader, /^__Host-infinity8_manager=/u);
  const cookie = cookieHeader.split(';', 1)[0];
  const csrf = login.json().csrfToken;
  assert.equal(typeof csrf, 'string');

  const status = await request(app.port, '/api/status', { cookie });
  assert.equal(status.status, 200);
  assert.deepEqual(status.json(), { maxInvitations: 150, canGenerate: true, publicUrlConfigured: true,
    publicOrigin: 'https://infinity-8-apotekku-web-production.up.railway.app', secretConfigured: true, databaseConfigured: false });

  const guests = Array.from({ length: 150 }, (_, index) => ({
    guestId: `G${String(index + 1).padStart(3, '0')}`,
    guestName: index === 2 ? 'Perusahaan 東京 <script>alert("test")</script>' : `Synthetic Guest ${index + 1}`
  }));
  const forbidden = await request(app.port, '/api/generate', { method: 'POST', cookie, body: { guests } });
  assert.equal(forbidden.status, 403);

  const generated = await request(app.port, '/api/generate', { method: 'POST', cookie, csrf, body: { guests } });
  assert.equal(generated.status, 200);
  const results = generated.json().invitations;
  assert.equal(results.length, 150);
  assert.equal(new Set(results.map((item) => item.invitationUrl)).size, 150);
  assert.deepEqual(results.map((item) => item.guestId), guests.map((item) => item.guestId));
  assert.deepEqual(results.map((item) => item.guestName), guests.map((item) => item.guestName));
  assert.ok(results.every((item) => item.invitationUrl.startsWith('https://infinity-8-apotekku-web-production.up.railway.app/#/undangan/v2.')));
  for (const result of [results[0], results[2], results[149]]) {
    const token = result.invitationUrl.split('/').at(-1);
    const resolved = validateInvitationToken(token, secret, now);
    assert.equal(resolved.valid, true);
    assert.equal(resolved.guest.name, result.guestName);
  }

  const logout = await request(app.port, '/api/auth/logout', { method: 'POST', cookie, csrf });
  assert.equal(logout.status, 204);
  assert.match(logout.headers['set-cookie'][0], /Max-Age=0/u);
  assert.equal((await request(app.port, '/api/status', { cookie })).status, 401);
});

test('public manager rate limits login attempts and protects its static surface', async (t) => {
  const app = await launch({ loginRateLimit: { limit: 2, windowMs: 15 * 60_000 } });
  t.after(app.close);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await request(app.port, '/api/auth/login', { method: 'POST', body: { username, password: 'invalid' } });
    assert.equal(response.status, 401);
  }
  const limited = await request(app.port, '/api/auth/login', { method: 'POST', body: { username, password: 'invalid' } });
  assert.equal(limited.status, 429);
  assert.deepEqual(limited.json(), { error: 'Login tidak dapat diproses. Coba lagi nanti.' });

  for (const route of ['/server.js', '/scripts/generate-invitations.js', '/lib/invitations.js', '/.env', '/data/guests.csv', '/output/invitations.csv', '/manager/']) {
    assert.equal((await request(app.port, route)).status, 404, route);
  }
  const frontend = await request(app.port, '/manager.js');
  assert.equal(frontend.status, 200);
  for (const forbidden of ['INVITATION_TOKEN_SECRET', 'INVITATION_MANAGER_PASSWORD_HASH', 'INVITATION_MANAGER_SESSION_SECRET']) {
    assert.equal(frontend.text.includes(forbidden), false);
  }
});

test('manager configuration rejects missing production credentials and malformed password hashes', () => {
  assert.throws(() => createPublicInvitationManagerServer({ secret, publicBaseUrl: 'https://site.example' }), /username configuration/u);
  assert.throws(() => createPublicInvitationManagerServer({ secret, publicBaseUrl: 'https://site.example', username, passwordHash: 'bad', sessionSecret }), /password hash configuration/u);
  assert.equal(parsePasswordHash(passwordHash).salt.length, 16);
  assert.equal(parsePasswordHash(passwordHash).expected.length, 64);
  assert.equal(parsePasswordHash(`scrypt$16384$8$1$${crypto.randomBytes(16).toString('base64url')}$short`), null);
});
