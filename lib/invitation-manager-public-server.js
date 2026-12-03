'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { issueInvitation, validateInvitationToken } = require('./invitations');
const { validateGuestBatch } = require('./invitation-manager-core');
const { COOKIE_NAME, createManagerAuth, createRateLimiter } = require('./invitation-manager-auth');
const { managerBaseUrl } = require('./invitation-manager-server');

const MANAGER_ROOT = path.resolve(__dirname, '..', 'manager');
const PUBLIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/manager.css', ['manager.css', 'text/css; charset=utf-8']],
  ['/manager.js', ['manager.js', 'text/javascript; charset=utf-8']],
  ['/manager-core.js', ['../lib/invitation-manager-core.js', 'text/javascript; charset=utf-8']]
]);
const MANAGER_BODY_LIMIT = 128 * 1024;
const AUTH_BODY_LIMIT = 8 * 1024;
const JSON_INVALID = JSON.stringify({ valid: false, guest: null });

function readJsonBody(request, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(request.headers['content-length'] || 0);
    if (declared > limit) {
      request.resume();
      reject(Object.assign(new Error('Invalid request.'), { statusCode: 413 }));
      return;
    }
    const chunks = [];
    let size = 0;
    let rejected = false;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        rejected = true;
        request.resume();
        reject(Object.assign(new Error('Invalid request.'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (rejected) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('Invalid request.'), { statusCode: 400 })); }
    });
    request.on('error', () => reject(Object.assign(new Error('Invalid request.'), { statusCode: 400 })));
  });
}

function sendJson(response, status, value, extra = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, max-age=0',
    Pragma: 'no-cache',
    Expires: '0',
    ...extra
  });
  response.end(typeof value === 'string' ? value : JSON.stringify(value));
}

function applyHeaders(response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  response.setHeader('Cache-Control', 'no-store, max-age=0');
}

function trustedOrigin(request) {
  const host = String(request.headers.host || '').toLowerCase();
  const local = process.env.NODE_ENV !== 'production' && /^(localhost|127\.0\.0\.1)(:\d+)?$/u.test(host);
  const railwayDomain = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.up\.railway\.app(?::\d+)?$/u.test(host);
  if (!local && !railwayDomain) return null;
  const forwardedProto = String(request.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const protocol = local && forwardedProto !== 'https' ? 'http:' : 'https:';
  return `${protocol}//${host}`;
}

function sameOriginMutation(request) {
  const expected = trustedOrigin(request);
  const origin = request.headers.origin;
  const fetchSite = request.headers['sec-fetch-site'];
  if (!expected || typeof origin !== 'string' || origin !== expected) return false;
  return !fetchSite || fetchSite === 'same-origin' || fetchSite === 'none';
}

function createPublicInvitationManagerServer({
  secret = process.env.INVITATION_TOKEN_SECRET || '',
  publicBaseUrl = process.env.PUBLIC_BASE_URL || '',
  username = process.env.INVITATION_MANAGER_USERNAME || '',
  passwordHash = process.env.INVITATION_MANAGER_PASSWORD_HASH || '',
  sessionSecret = process.env.INVITATION_MANAGER_SESSION_SECRET || '',
  now = Date.now,
  loginRateLimit = {},
  globalLoginRateLimit = {},
  generationRateLimit = {}
} = {}) {
  const baseUrl = managerBaseUrl(publicBaseUrl);
  if (!/^[\da-fA-F]{64}$/u.test(secret)) throw new Error('Invitation token secret configuration is invalid.');
  if (!baseUrl) throw new Error('Public invitation URL configuration is invalid.');
  const auth = createManagerAuth({ username, passwordHash, sessionSecret, now });
  const limiter = createRateLimiter({ limit: 12, windowMs: 60_000, now, ...generationRateLimit });
  const loginLimiter = createRateLimiter({ limit: 5, windowMs: 15 * 60_000, now, maxEntries: 10_000, ...loginRateLimit });
  const globalLoginLimiter = createRateLimiter({ limit: 20, windowMs: 15 * 60_000, now, maxEntries: 1, ...globalLoginRateLimit });

  const server = http.createServer(async (request, response) => {
    applyHeaders(response);
    let pathname;
    try { pathname = new URL(request.url, 'https://manager.invalid').pathname; }
    catch { response.writeHead(400).end(); return; }

    if (pathname === '/healthz') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD' }).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': 2 });
      if (request.method === 'HEAD') response.end(); else response.end('ok');
      return;
    }

    const session = auth.parseCookie(request.headers.cookie);
    if (pathname === '/api/auth/session') {
      if (request.method !== 'GET') {
        response.writeHead(405, { Allow: 'GET' }).end();
      } else if (!session) sendJson(response, 401, { authenticated: false });
      else sendJson(response, 200, { authenticated: true, csrfToken: session.csrfToken });
      return;
    }

    if (pathname === '/api/auth/login') {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' }).end();
        return;
      }
      if (!sameOriginMutation(request)) {
        sendJson(response, 403, { error: 'Permintaan tidak dapat diproses.' });
        request.resume();
        return;
      }
      const address = request.socket.remoteAddress || 'unknown';
      if (!loginLimiter.allow(address) || !globalLoginLimiter.allow('all-admin-logins')) {
        sendJson(response, 429, { error: 'Login tidak dapat diproses. Coba lagi nanti.' });
        request.resume();
        return;
      }
      if (String(request.headers['content-type'] || '').toLowerCase().split(';', 1)[0].trim() !== 'application/json') {
        sendJson(response, 401, { error: 'Kredensial tidak valid.' });
        request.resume();
        return;
      }
      let body;
      try { body = await readJsonBody(request, AUTH_BODY_LIMIT); }
      catch { sendJson(response, 401, { error: 'Kredensial tidak valid.' }); return; }
      let valid = false;
      try {
        valid = Boolean(body && typeof body === 'object' && !Array.isArray(body)
          && await auth.verifyCredentials(body.username, body.password));
      } catch {
        sendJson(response, 500, { error: 'Login tidak dapat diproses.' });
        return;
      }
      if (!valid) {
        sendJson(response, 401, { error: 'Kredensial tidak valid.' });
        return;
      }
      const created = auth.createSession();
      loginLimiter.reset(address);
      const secure = trustedOrigin(request)?.startsWith('https:');
      const cookie = `${COOKIE_NAME}=${created.cookieValue}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(8 * 60 * 60)}`;
      if (!secure) {
        sendJson(response, 500, { error: 'Login tidak tersedia pada koneksi yang tidak aman.' });
        return;
      }
      sendJson(response, 200, { authenticated: true, csrfToken: created.csrfToken }, { 'Set-Cookie': cookie });
      return;
    }

    if (pathname === '/api/auth/logout') {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' }).end();
        return;
      }
      if (!sameOriginMutation(request) || !session || !auth.verifyCsrf(session, request.headers['x-csrf-token'])) {
        sendJson(response, session ? 403 : 401, { error: 'Permintaan tidak dapat diproses.' });
        request.resume();
        return;
      }
      auth.deleteSession(session);
      response.writeHead(204, {
        'Cache-Control': 'no-store, max-age=0',
        'Set-Cookie': `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`
      }).end();
      return;
    }

    if (pathname === '/api/status' || pathname === '/api/generate') {
      if (!session) {
        sendJson(response, 401, { error: 'Autentikasi diperlukan.' });
        request.resume();
        return;
      }
      if (pathname === '/api/status') {
        if (request.method !== 'GET') {
          response.writeHead(405, { Allow: 'GET' }).end();
          return;
        }
        sendJson(response, 200, { maxInvitations: 150, canGenerate: true, publicUrlConfigured: true, secretConfigured: true });
        return;
      }
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' }).end();
        return;
      }
      if (!sameOriginMutation(request) || !auth.verifyCsrf(session, request.headers['x-csrf-token'])) {
        sendJson(response, 403, { error: 'Permintaan tidak dapat diproses.' });
        request.resume();
        return;
      }
      if (!limiter.allow(request.socket.remoteAddress || 'unknown')) {
        sendJson(response, 429, { error: 'Terlalu banyak permintaan. Coba lagi sebentar.' });
        request.resume();
        return;
      }
      if (String(request.headers['content-type'] || '').toLowerCase().split(';', 1)[0].trim() !== 'application/json') {
        sendJson(response, 415, { error: 'Format permintaan tidak didukung.' });
        request.resume();
        return;
      }
      let body;
      try { body = await readJsonBody(request, MANAGER_BODY_LIMIT); }
      catch (error) {
        sendJson(response, error.statusCode || 400, { error: 'Permintaan tidak valid atau terlalu besar.' });
        return;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(response, 400, { error: 'Format data undangan tidak valid.' });
        return;
      }
      let guests;
      try { guests = validateGuestBatch(body.guests); }
      catch (error) {
        sendJson(response, 400, { error: error.message });
        return;
      }
      try {
        const tokens = new Set();
        const invitations = guests.map(({ guestId, guestName }) => {
          const token = issueInvitation({ guestId, guestName }, secret, now());
          if (!token.startsWith('v2.') || tokens.has(token)) throw new Error('Token generation failed.');
          tokens.add(token);
          const checked = validateInvitationToken(token, secret, now());
          if (!checked.valid || checked.guest.name !== guestName.trim().normalize('NFC')) throw new Error('Token validation failed.');
          return { guestId, guestName: checked.guest.name, invitationUrl: `${baseUrl}/#/undangan/${token}` };
        });
        sendJson(response, 200, { invitations });
      } catch {
        sendJson(response, 500, { error: 'Token tidak dapat dibuat. Periksa konfigurasi server.' });
      }
      return;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const file = PUBLIC_FILES.get(pathname);
    if (!file) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    const filename = path.resolve(MANAGER_ROOT, file[0]);
    let stat;
    try { stat = await fs.promises.stat(filename); if (!stat.isFile()) throw new Error('Not a file.'); }
    catch { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': file[1], 'Content-Length': stat.size });
    if (request.method === 'HEAD') response.end(); else fs.createReadStream(filename).pipe(response);
  });
  server.requestTimeout = 20_000;
  server.headersTimeout = 10_000;
  return server;
}

module.exports = { createPublicInvitationManagerServer, readJsonBody, sameOriginMutation, trustedOrigin };
