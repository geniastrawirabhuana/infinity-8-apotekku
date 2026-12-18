'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { issueInvitation, validateInvitationClaims, validateInvitationToken } = require('./invitations');
const { reserveNameSlug } = require('./name-invitation-slugs');
const { validateGuestBatch, normalizeDistributionPicName } = require('./invitation-manager-core');
const { COOKIE_NAME, createManagerAuth, createRateLimiter } = require('./invitation-manager-auth');
const { createEventPool, withTransaction } = require('./event-db');
const { clientAddress } = require('./client-address');
const { tokenDigest } = require('./event-public-api');
const { handleAdminApi } = require('./event-admin-api');
const { lockEventDataMutation, readInvitationTokenEpoch } = require('./event-data-reset');
const { readDefaultInvitationExpiry } = require('./invitation-expiry');

const MANAGER_ROOT = path.resolve(__dirname, '..', 'manager');
const PUBLIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/manager.css', ['manager.css', 'text/css; charset=utf-8']],
  ['/manager.js', ['manager.js', 'text/javascript; charset=utf-8']],
  ['/dashboard.js', ['dashboard.js', 'text/javascript; charset=utf-8']],
  ['/manager-core.js', ['../lib/invitation-manager-core.js', 'text/javascript; charset=utf-8']],
  ['/assets/logo/logo.png', ['../assets/logo/logo.png', 'image/png']]
]);
const MANAGER_BODY_LIMIT = 128 * 1024;
const AUTH_BODY_LIMIT = 8 * 1024;
const JSON_INVALID = JSON.stringify({ valid: false, guest: null });

const DISTRIBUTION_PIC_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function checkedInactivePicChoices(value) {
  if (value === undefined) return new Map();
  if (!Array.isArray(value) || value.length > 150) throw Object.assign(new Error('Pilihan penanganan PIC nonaktif tidak valid.'), { statusCode: 400 });
  const choices = new Map();
  for (const choice of value) {
    if (!choice || typeof choice !== 'object' || !DISTRIBUTION_PIC_UUID.test(choice.id)
      || !['keep', 'reactivate', 'unassigned'].includes(choice.action) || choices.has(choice.id.toLowerCase())) {
      throw Object.assign(new Error('Pilihan penanganan PIC nonaktif tidak valid.'), { statusCode: 400 });
    }
    choices.set(choice.id.toLowerCase(), choice.action);
  }
  return choices;
}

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
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-src https://drive.google.com https://docs.google.com https://drive.usercontent.google.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  response.setHeader('Cache-Control', 'no-store, max-age=0');
}

function trustedOrigin(request) {
  const host = String(request.headers.host || '').toLowerCase();
  const local = process.env.NODE_ENV !== 'production' && /^(localhost|127\.0\.0\.1)(:\d+)?$/u.test(host);
  const railwayDomain = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.up\.railway\.app(?::\d+)?$/u.test(host);
  const officialDomain = host === 'infinity8.apotekku.com';
  if (!local && !railwayDomain && !officialDomain) return null;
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

function configuredPublicOrigin(value, allowedLanOrigin, production) {
  let url;
  try { url = new URL(value); } catch { return ''; }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return '';
  if (url.protocol === 'https:') return url.origin;
  if (production || url.protocol !== 'http:') return '';
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return url.origin;
  if (url.port !== '3000') return '';
  const parts = url.hostname.split('.').map(Number);
  const privateIp = parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    && (parts[0] === 10 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
      || (parts[0] === 192 && parts[1] === 168));
  return privateIp && allowedLanOrigin === url.origin ? url.origin : '';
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
  generationRateLimit = {},
  pool = createEventPool(),
  allowUnregisteredGeneration = false
} = {}) {
  const baseUrl = configuredPublicOrigin(publicBaseUrl, process.env.INVITATION_MANAGER_ALLOWED_LAN_ORIGIN || '', process.env.NODE_ENV === 'production');
  if (!/^[\da-fA-F]{64}$/u.test(secret)) throw new Error('Invitation token secret configuration is invalid.');
  if (!baseUrl) throw new Error('Public invitation URL configuration is invalid.');
  const auth = createManagerAuth({ username, passwordHash, sessionSecret, now });
  const refreshSessionCookie = (response, session) => {
    const refreshed = auth.touchSession(session);
    if (!refreshed) return null;
    response.setHeader('Set-Cookie', `${COOKIE_NAME}=${refreshed.cookieValue}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${refreshed.maxAgeSeconds}`);
    return refreshed;
  };
  const limiter = createRateLimiter({ limit: 12, windowMs: 60_000, now, ...generationRateLimit });
  const loginLimiter = createRateLimiter({ limit: 5, windowMs: 15 * 60_000, now, maxEntries: 10_000, ...loginRateLimit });
  const globalLoginLimiter = createRateLimiter({ limit: 20, windowMs: 15 * 60_000, now, maxEntries: 1, ...globalLoginRateLimit });
  const resetRateLimiter = createRateLimiter({ limit: 3, windowMs: 15 * 60_000, now, maxEntries: 10_000 });
  const resetAddressRateLimiter = createRateLimiter({ limit: 6, windowMs: 15 * 60_000, now, maxEntries: 10_000 });
  const passwordChangeLimiter = createRateLimiter({ limit: 3, windowMs: 15 * 60_000, now, maxEntries: 10_000 });

  async function syncAdminCredentials() {
    if (!pool) return;
    await pool.query(`INSERT INTO admin_auth_credentials (username, password_hash, updated_by)
      VALUES ($1, $2, $1) ON CONFLICT (username) DO NOTHING`, [username, passwordHash]);
    const stored = await pool.query('SELECT password_hash, credential_version FROM admin_auth_credentials WHERE username = $1', [username]);
    if (!stored.rows.length) throw new Error('Administrator credential is unavailable.');
    auth.updateCredentials(stored.rows[0].password_hash, stored.rows[0].credential_version);
  }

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

    if (pool && (pathname.startsWith('/api/auth/') || pathname.startsWith('/api/admin/') || pathname === '/api/status' || pathname === '/api/generate')) {
      try { await syncAdminCredentials(); }
      catch {
        sendJson(response, 503, { error: 'Layanan administrator sementara tidak tersedia.' });
        request.resume();
        return;
      }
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
      const address = clientAddress(request);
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
      const secure = trustedOrigin(request)?.startsWith('https:') || (process.env.NODE_ENV !== 'production' && /^(localhost|127\.0\.0\.1)(:\d+)?$/u.test(String(request.headers.host || '')));
      const cookie = `${COOKIE_NAME}=${created.cookieValue}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${created.maxAgeSeconds}`;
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

    if (await handleAdminApi({ request, response, pathname, pool, session, auth, username, secret, publicBaseUrl: baseUrl, sendJson, readJsonBody, sameOriginMutation, resetRateLimiter, resetAddressRateLimiter, passwordChangeLimiter, getClientAddress: clientAddress, refreshSession: (currentSession) => refreshSessionCookie(response, currentSession) })) return;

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
        refreshSessionCookie(response, session);
        let remaining = 150;
        let registeredIds = [];
        let recoverableGuests = [];
        if (pool) {
          try {
            const current = await pool.query("SELECT guest_id FROM guests WHERE invitation_status <> 'void'");
            const reservedIds = await pool.query('SELECT DISTINCT guest_id FROM guests');
            remaining = Math.max(0, 150 - current.rows.length);
            registeredIds = [...new Set(reservedIds.rows.map((row) => row.guest_id))];
            const recoverable = await pool.query(`SELECT min(id::text) AS guest_uuid, guest_id, min(guest_name) AS guest_name, min(phone_number) AS phone_number FROM guests
              WHERE invitation_status <> 'void' AND token_digest IS NOT NULL AND guest_id ~ '^G[0-9]{3}$'
              GROUP BY guest_id HAVING count(*) = 1 ORDER BY guest_id`);
            recoverableGuests = recoverable.rows.map((row) => ({ guestUuid: row.guest_uuid, guestId: row.guest_id, guestName: row.guest_name, phoneNumber: row.phone_number || '' }));
          } catch { sendJson(response, 503, { error: 'Database belum tersedia.' }); return; }
        }
        sendJson(response, 200, { maxInvitations: 150, canGenerate: Boolean(pool), publicUrlConfigured: true, publicOrigin: baseUrl, secretConfigured: true, databaseConfigured: Boolean(pool), ...(pool ? { remaining, registeredIds, recoverableGuests } : {}) });
        return;
      }
      if (!pool && !allowUnregisteredGeneration) {
        sendJson(response, 503, { error: 'Database belum dikonfigurasi; pembuatan undangan dinonaktifkan.' });
        request.resume();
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
      if (!limiter.allow(clientAddress(request))) {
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

      if (!pool) {
        sendJson(response, 503, { error: 'Database diperlukan agar tautan pendek tersimpan dan tetap berlaku.' });
        return;
      }
      let guests;
      try { guests = validateGuestBatch(body.guests); }
      catch (error) {
        sendJson(response, 400, { error: error.message });
        return;
      }
      let inactivePicChoices;
      try { inactivePicChoices = checkedInactivePicChoices(body.inactivePicChoices); }
      catch (error) { sendJson(response, error.statusCode || 400, { error: error.message }); return; }
      const previousTokens = body.guests.map((guest, index) => {
        const token = guest.previousToken;
        if (token === undefined) return null;
        if (typeof token !== 'string' || token.length > 4096) return false;
        const claims = validateInvitationClaims(token, secret, now());
        return claims.valid && claims.guest.id === guests[index].guestId ? token : false;
      });
      if (previousTokens.includes(false)) {
        sendJson(response, 400, { error: 'Tautan lama tidak valid untuk perubahan nama.' });
        return;
      }
      const previousCodes = body.guests.map((guest) => {
        const code = guest.previousCode;
        return code === undefined ? null : (typeof code === 'string' && /^(?:[a-z0-9]+(?:-[a-z0-9]+)*|(?:[a-z0-9-]{1,48}-)?[A-Za-z0-9_-]{16})$/u.test(code) && code.length <= 160 ? code : false);
      });
      if (previousCodes.includes(false) || previousCodes.some((code, index) => code && previousTokens[index])) {
        sendJson(response, 400, { error: 'Tautan lama tidak valid untuk perubahan nama.' });
        return;
      }
      refreshSessionCookie(response, session);
      try {
        let invitations = [];
        const tokens = new Set();
        let createdCount = 0;
        let recoveredCount = 0;
        if (pool) {
          await withTransaction(pool, async (client) => {
            await lockEventDataMutation(client);
            await client.query('SELECT pg_advisory_xact_lock(44150)');
            const validAfter = await readInvitationTokenEpoch(client);
            const expiresAt = await readDefaultInvitationExpiry(client);
            if (expiresAt <= now()) throw Object.assign(new Error('Atur masa berlaku URL baru ke waktu WITA yang masih akan datang.'), { statusCode: 409 });
            const assignmentsByName = new Map();
            const assignments = guests.map((guest) => {
              if (!guest.distributionPicProvided || !guest.distributionPic) return null;
              const normalized = normalizeDistributionPicName(guest.distributionPic);
              if (assignmentsByName.has(normalized.normalizedName)) return assignmentsByName.get(normalized.normalizedName);
              return { normalized, guest };
            });
            for (const entry of assignments) {
              if (!entry || entry.id || entry.name === '') continue;
              const normalized = entry.normalized;
              await client.query(`INSERT INTO distribution_pics (pic_name, normalized_name) VALUES ($1, $2)
                ON CONFLICT (normalized_name) DO NOTHING`, [normalized.name, normalized.normalizedName]);
              const found = await client.query('SELECT id, pic_name, is_active FROM distribution_pics WHERE normalized_name = $1 FOR UPDATE', [normalized.normalizedName]);
              if (!found.rows.length) throw new Error('PIC tidak dapat disiapkan.');
              const pic = found.rows[0];
              if (!pic.is_active) {
                const action = inactivePicChoices.get(String(pic.id).toLowerCase());
                if (!action) throw Object.assign(new Error(`PIC ${pic.pic_name} berstatus nonaktif. Pilih penanganan di preview impor lalu coba kembali.`), { statusCode: 409 });
                if (action === 'unassigned') {
                  assignmentsByName.set(normalized.normalizedName, { id: null, name: '' });
                  continue;
                }
                if (action === 'reactivate') {
                  await client.query('UPDATE distribution_pics SET is_active = true, updated_at = now() WHERE id = $1', [pic.id]);
                  await client.query(`INSERT INTO admin_audit_logs (admin_identifier, action, target_type, target_id, previous_state, new_state)
                    VALUES ($1, 'distribution_pic_activate', 'distribution_pic', $2, $3, $4)`, [username, pic.id, { name: pic.pic_name, active: false }, { name: pic.pic_name, active: true }]);
                }
              }
              assignmentsByName.set(normalized.normalizedName, { id: pic.id, name: pic.pic_name });
            }
            for (const [normalizedName, pic] of assignmentsByName) {
              await client.query(`INSERT INTO admin_audit_logs (admin_identifier, action, target_type, target_id, new_state)
                VALUES ($1, 'distribution_pic_create', 'distribution_pic', $2, $3)
                ON CONFLICT DO NOTHING`, [username, pic.id, { name: pic.name, imported: true, normalizedName }]);
            }
            const picByIndex = guests.map((guest) => {
              if (!guest.distributionPicProvided) return null;
              if (!guest.distributionPic) return { id: null, name: '' };
              const normalized = normalizeDistributionPicName(guest.distributionPic);
              return assignmentsByName.get(normalized.normalizedName) || { id: null, name: '' };
            });
            invitations = guests.map(({ guestId, guestName, phoneNumber }, index) => {
              const issuedAt = Math.max(now(), validAfter);
              const token = issueInvitation({ guestId, guestName }, secret, issuedAt, expiresAt);
              if (!token.startsWith('v2.') || tokens.has(token)) throw new Error('Token generation failed.');
              tokens.add(token);
              const checked = validateInvitationToken(token, secret, now());
              if (!checked.valid || checked.guest.name !== guestName.trim().normalize('NFC')) throw new Error('Token validation failed.');
              return { guestId, guestName: checked.guest.name, phoneNumber, phoneNumberProvided: guests[index].phoneNumberProvided,
                distributionPicProvided: guests[index].distributionPicProvided, distributionPic: picByIndex[index]?.name || '', distributionPicId: picByIndex[index]?.id || null,
                token, expiresAt: new Date(expiresAt).toISOString(), code: null, invitationUrl: null };
            });
            const current = await client.query("SELECT count(*)::integer AS count FROM guests WHERE invitation_status <> 'void'");
            let registered = current.rows[0].count;
            for (const [index, item] of invitations.entries()) {
              const token = item.token;
              const oldToken = previousTokens[index];
              const oldCode = previousCodes[index];
              const matchingAny = await client.query(`SELECT id, guest_name, phone_number, distribution_pic_id, distribution_pic, token_digest, invitation_status FROM guests
                WHERE guest_id = $1 ORDER BY created_at, id FOR UPDATE`, [item.guestId]);
              const matching = { rows: matchingAny.rows.filter((row) => row.invitation_status !== 'void') };
              let guestRef;
              let linkExpiry = expiresAt;
              if (oldToken || oldCode) {
                const claims = oldToken ? validateInvitationClaims(oldToken, secret, now()) : null;
                if (claims && (!claims.valid || claims.issuedAt < validAfter)) throw Object.assign(new Error('Tautan lama sudah tidak berlaku.'), { statusCode: 409 });
                const prior = oldToken
                  ? await client.query(`SELECT g.id, g.phone_number FROM guests g WHERE g.guest_id = $2 AND g.invitation_status <> 'void'
                    AND ((g.token_digest = $1 AND g.guest_name = $3) OR EXISTS
                      (SELECT 1 FROM guest_token_claims t WHERE t.token_digest = $1 AND t.guest_ref = g.id
                        AND t.guest_id = $2 AND t.guest_name = $3))`,
                  [tokenDigest(oldToken), claims.guest.id, claims.guest.name])
                  : await client.query(`SELECT g.id, g.phone_number FROM invitation_short_links s JOIN guests g ON g.id = s.guest_ref
                    WHERE s.code = $1 AND g.guest_id = $2 AND g.invitation_status <> 'void' FOR UPDATE OF g`,
                  [oldCode, item.guestId]);
                if (prior.rows.length !== 1) throw Object.assign(new Error('Tautan lama tidak cocok dengan registry.'), { statusCode: 409 });
                guestRef = prior.rows[0].id;
                if (!item.phoneNumberProvided) item.phoneNumber = prior.rows[0].phone_number || '';
                const previous = matching.rows.find((row) => row.id === guestRef);
                if (!previous) throw Object.assign(new Error('Undangan lama tidak ditemukan.'), { statusCode: 409 });
                const primaryLink = await client.query('SELECT expires_at FROM invitation_short_links WHERE guest_ref = $1 AND is_primary FOR UPDATE', [guestRef]);
                if (primaryLink.rows[0]) linkExpiry = new Date(primaryLink.rows[0].expires_at).getTime();
                if (previous.token_digest) {
                  await client.query(`INSERT INTO guest_token_claims (token_digest, guest_ref, guest_id, guest_name)
                    VALUES ($1, $2, $3, $4) ON CONFLICT (token_digest) DO NOTHING`,
                  [previous.token_digest, guestRef, item.guestId, previous.guest_name]);
                }
                if (!item.distributionPicProvided) {
                  item.distributionPicId = previous.distribution_pic_id || null;
                  item.distributionPic = previous.distribution_pic || '';
                }
                await client.query(`UPDATE guests SET guest_name = $2, phone_number = CASE WHEN $3 THEN $4 ELSE phone_number END,
                  distribution_pic_id = CASE WHEN $5 THEN $6::uuid ELSE distribution_pic_id END,
                  distribution_pic = CASE WHEN $5 THEN NULLIF($7, '') ELSE distribution_pic END, updated_at = now() WHERE id = $1`,
                [guestRef, item.guestName, item.phoneNumberProvided, item.phoneNumber || null, item.distributionPicProvided, item.distributionPicId, item.distributionPic]);
                await client.query(`INSERT INTO admin_audit_logs (admin_identifier, action, target_type, target_id, previous_state, new_state)
                  VALUES ($1, 'guest_rename', 'guest', $2, $3, $4)`, [username, guestRef, { guestName: previous.guest_name }, { guestName: item.guestName }]);
                recoveredCount += 1;
              } else if (matching.rows.length) {
                if (matching.rows.length !== 1) {
                  throw Object.assign(new Error(`ID ${item.guestId} memiliki beberapa record. Gunakan tautan lama yang tepat atau selesaikan konflik registry terlebih dahulu.`), { statusCode: 409 });
                }
                if (matching.rows.some((row) => row.guest_name !== item.guestName)) {
                  throw Object.assign(new Error(`ID ${item.guestId} sudah digunakan untuk nama berbeda. Pilih ID lain.`), { statusCode: 409 });
                }
                guestRef = matching.rows[0].id;
                if (!item.phoneNumberProvided) item.phoneNumber = matching.rows[0].phone_number || '';
                if (!item.distributionPicProvided) {
                  item.distributionPicId = matching.rows[0].distribution_pic_id || null;
                  item.distributionPic = matching.rows[0].distribution_pic || '';
                } else await client.query('UPDATE guests SET distribution_pic_id = $2::uuid, distribution_pic = NULLIF($3, \'\'), updated_at = now() WHERE id = $1', [guestRef, item.distributionPicId, item.distributionPic]);
                const primaryLink = await client.query('SELECT code, expires_at FROM invitation_short_links WHERE guest_ref = $1 AND is_primary FOR UPDATE', [guestRef]);
                if (primaryLink.rows[0]) linkExpiry = new Date(primaryLink.rows[0].expires_at).getTime();
                recoveredCount += 1;
              } else {
                if (matchingAny.rows.length) throw Object.assign(new Error(`ID ${item.guestId} pernah digunakan dan tidak dapat dipakai ulang.`), { statusCode: 409 });
                if (registered >= 150) throw Object.assign(new Error('Batas total 150 undangan terdaftar telah tercapai.'), { statusCode: 409 });
                const saved = await client.query('INSERT INTO guests (guest_id, guest_name, phone_number, distribution_pic_id, distribution_pic, token_digest) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [item.guestId, item.guestName, item.phoneNumber || null, item.distributionPicId, item.distributionPic || null, tokenDigest(token)]);
                guestRef = saved.rows[0].id;
                registered += 1;
                createdCount += 1;
                await client.query(`INSERT INTO admin_audit_logs (admin_identifier, action, target_type, target_id, new_state)
                  VALUES ($1, 'guest_create', 'guest', $2, $3)`, [username, guestRef, { guestId: item.guestId }]);
              }
              if (oldToken || oldCode || matching.rows.length) {
                await client.query(`INSERT INTO guest_token_claims (token_digest, guest_ref, guest_id, guest_name)
                  VALUES ($1, $2, $3, $4)`, [tokenDigest(token), guestRef, item.guestId, item.guestName]);
              }
              const slug = await reserveNameSlug(client, guestRef, item.guestName);
              item.guestUuid = String(guestRef);
              await client.query('UPDATE invitation_short_links SET is_primary = false WHERE guest_ref = $1', [guestRef]);
              await client.query(`INSERT INTO invitation_short_links (code, guest_ref, expires_at, is_primary, is_name_slug)
                VALUES ($1, $2, to_timestamp($3 / 1000.0), true, true)
                ON CONFLICT (code) DO UPDATE SET is_primary = true, is_name_slug = true
                WHERE invitation_short_links.guest_ref = EXCLUDED.guest_ref`, [slug, guestRef, linkExpiry]);
              const savedSlug = await client.query('SELECT guest_ref FROM invitation_short_links WHERE code = $1', [slug]);
              if (savedSlug.rows[0]?.guest_ref !== guestRef) throw Object.assign(new Error('Slug undangan bertabrakan dengan tautan yang sudah terdaftar.'), { statusCode: 409 });
              item.code = slug;
              item.invitationUrl = `${baseUrl}/u/${slug}`;
              item.expiresAt = new Date(linkExpiry).toISOString();
            }
          });
        }
        sendJson(response, 200, { invitations: invitations.map(({ guestId, guestUuid, guestName, phoneNumber, expiresAt, invitationUrl }) => ({ guestId, guestUuid: guestUuid || '', guestName, phoneNumber: phoneNumber || '', expiresAt, invitationUrl })), createdCount, recoveredCount });
      } catch (error) {
        if (!error.statusCode) {
          if (process.env.NODE_ENV === 'production') {
            console.error('Invitation URL generation failed', { code: error.code || error.name || 'unknown' });
          } else {
            console.error('Invitation URL generation failed', error);
          }
        }
        sendJson(response, error.statusCode === 409 ? 409 : 500, { error: error.statusCode === 409 ? error.message : 'Token tidak dapat dibuat. Periksa konfigurasi server.' });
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

module.exports = { configuredPublicOrigin, createPublicInvitationManagerServer, readJsonBody, sameOriginMutation, trustedOrigin };
