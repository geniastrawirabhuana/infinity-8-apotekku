'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createAppServer } = require('../server');
const { validateSubmission } = require('../lib/event-public-api');
const { clientAddress, isPrivatePeer } = require('../lib/client-address');
const { trustedOrigin } = require('../lib/invitation-manager-public-server');

test('official domain is an explicit trusted production origin', () => {
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    assert.equal(trustedOrigin({ headers: { host: 'infinity8.apotekku.com', 'x-forwarded-proto': 'http' } }), 'https://infinity8.apotekku.com');
    assert.equal(trustedOrigin({ headers: { host: 'unknown.example.com', 'x-forwarded-proto': 'https' } }), null);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous;
  }
});

test('Railway client IP is used only for an explicitly trusted private proxy peer', () => {
  const previous = { NODE_ENV: process.env.NODE_ENV, TRUST_RAILWAY_PROXY: process.env.TRUST_RAILWAY_PROXY };
  try {
    const request = { socket: { remoteAddress: 'fd12:abcd::1' }, headers: { 'x-real-ip': '203.0.113.21' } };
    process.env.NODE_ENV = 'production';
    delete process.env.TRUST_RAILWAY_PROXY;
    assert.equal(clientAddress(request), 'fd12:abcd::1');
    process.env.TRUST_RAILWAY_PROXY = '1';
    assert.equal(clientAddress(request), '203.0.113.21');
    request.socket.remoteAddress = '198.51.100.7';
    assert.equal(clientAddress(request), '198.51.100.7');
    request.socket.remoteAddress = 'fd12:abcd::1';
    request.headers['x-real-ip'] = '203.0.113.21, 198.51.100.7';
    assert.equal(clientAddress(request), 'fd12:abcd::1');
    process.env.NODE_ENV = 'development';
    request.headers['x-real-ip'] = '203.0.113.21';
    assert.equal(clientAddress(request), 'fd12:abcd::1');
    assert.equal(isPrivatePeer('10.0.0.1'), true);
    assert.equal(isPrivatePeer('8.8.8.8'), false);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('single-domain admin proxy preserves public host and strips spoofed forwarded headers', async () => {
  const previous = process.env.ADMIN_PROXY_URL;
  const upstream = http.createServer((request, response) => {
    assert.equal(request.headers.host, 'invite.example.test');
    assert.equal(request.headers['x-forwarded-host'], 'invite.example.test');
    assert.equal(request.headers['x-forwarded-proto'], 'https');
    response.writeHead(200, { 'Content-Type': request.url === '/api/admin/unicode' ? 'application/json; charset=utf-8' : 'text/plain', 'Set-Cookie': [
      '__Host-infinity8_manager=ok; Path=/; Secure; HttpOnly; SameSite=Strict',
      'admin-preference=ok; Path=/; Secure; SameSite=Strict'
    ] });
    if (request.url === '/api/admin/unicode') {
      response.end(JSON.stringify({ caption: String.fromCodePoint(0x1F4C5, 0x1F558, 0x1F565, 0x1F4CD, 0x1F454, 0x1F4DE, 0x1F517, 0x2764, 0xFE0F) }));
    } else response.end('admin');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const port = upstream.address().port;
  process.env.ADMIN_PROXY_URL = `http://127.0.0.1:${port}`;
  const app = createAppServer({ pool: null });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const appPort = app.address().port;
  try {
    const redirect = await new Promise((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port: appPort, path: '/admin', headers: { host: 'invite.example.test', 'x-forwarded-proto': 'http' } }, (response) => resolve(response));
      request.on('error', reject); request.end();
    });
    assert.equal(redirect.statusCode, 308);
    assert.equal(redirect.headers.location, '/admin/');
    const proxied = await new Promise((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port: appPort, path: '/admin/', headers: { host: 'invite.example.test', 'x-forwarded-host': 'attacker.test', 'x-forwarded-proto': 'http' } }, (response) => resolve(response));
      request.on('error', reject); request.end();
    });
    assert.equal(proxied.statusCode, 200);
    assert.match(proxied.headers['set-cookie'][0], /^__Host-infinity8_manager=.*Path=\/;/u);
    assert.doesNotMatch(proxied.headers['set-cookie'][0], /Path=\/admin\//u);
    assert.match(proxied.headers['set-cookie'][1], /Path=\/admin\//u);
    const proxiedUnicode = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: appPort, path: '/admin/api/admin/unicode', headers: { host: 'invite.example.test' } }, resolve).on('error', reject);
    });
    const proxiedUnicodeChunks = [];
    for await (const chunk of proxiedUnicode) proxiedUnicodeChunks.push(chunk);
    const proxiedUnicodeBytes = Buffer.concat(proxiedUnicodeChunks);
    const proxiedCaption = JSON.parse(proxiedUnicodeBytes.toString('utf8')).caption;
    assert.equal(proxiedCaption, String.fromCodePoint(0x1F4C5, 0x1F558, 0x1F565, 0x1F4CD, 0x1F454, 0x1F4DE, 0x1F517, 0x2764, 0xFE0F));
    assert.ok(proxiedUnicodeBytes.includes(Buffer.from(String.fromCodePoint(0x1F4C5), 'utf8')));
  } finally {
    await new Promise((resolve) => app.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
    if (previous === undefined) delete process.env.ADMIN_PROXY_URL; else process.env.ADMIN_PROXY_URL = previous;
  }
});

test('WO-060 public CSP allows only the existing map and Google Drive frame hosts', async () => {
  const app = createAppServer({ pool: null });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  try {
    const response = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: app.address().port, path: '/' }, resolve).on('error', reject);
    });
    const csp = response.headers['content-security-policy'];
    response.resume();
    await new Promise((resolve) => response.on('end', resolve));
    assert.match(csp, /frame-src https:\/\/www\.google\.com https:\/\/drive\.google\.com/u);
    assert.doesNotMatch(csp, /frame-src[^;]*\*/u);
  } finally { await new Promise((resolve) => app.close(resolve)); }
});

test('universal RSVP accepts a named direct submission and rejects missing identity', () => {
  const settings = { guestbookEnabled: true, maxMessageLength: 500, maxAttendanceCount: 10 };
  const valid = validateSubmission({ submissionId: '11111111-1111-4111-8111-111111111111', idempotencyKey: '22222222-2222-4222-8222-222222222222', name: 'Tamu Langsung', attendance: 'attending', guestCount: 1, message: '' }, settings);
  assert.equal(valid, null);
  const invalid = validateSubmission({ idempotencyKey: '22222222-2222-4222-8222-222222222222', attendance: 'attending', guestCount: 1, message: '' }, settings);
  assert.equal(invalid, 'Nama tamu/perusahaan wajib diisi dan maksimal 80 karakter.');
  const overLimit = validateSubmission({ submissionId: '11111111-1111-4111-8111-111111111111', idempotencyKey: '22222222-2222-4222-8222-222222222222', name: 'Tamu Langsung', attendance: 'attending', guestCount: 11, message: '' }, settings);
  assert.equal(overLimit, 'Jumlah kehadiran maksimal 10.');
});
