'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { issueInvitation, validateInvitationToken } = require('./invitations');
const { validateGuestBatch } = require('./invitation-manager-core');

const MANAGER_ROOT = path.resolve(__dirname, '..', 'manager');
const STATIC_FILES = new Map([
  ['/', [path.join(MANAGER_ROOT, 'index.html'), 'text/html; charset=utf-8']],
  ['/index.html', [path.join(MANAGER_ROOT, 'index.html'), 'text/html; charset=utf-8']],
  ['/manager.css', [path.join(MANAGER_ROOT, 'manager.css'), 'text/css; charset=utf-8']],
  ['/manager-core.js', [path.join(__dirname, 'invitation-manager-core.js'), 'text/javascript; charset=utf-8']],
  ['/manager.js', [path.join(MANAGER_ROOT, 'manager.js'), 'text/javascript; charset=utf-8']]
]);
const REQUEST_BODY_LIMIT = 128 * 1024;

function managerBaseUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return '';
  }
}

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, max-age=0',
    Pragma: 'no-cache',
    Expires: '0'
  });
  response.end(JSON.stringify(body));
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const declaredLength = Number(request.headers['content-length'] || 0);
    if (declaredLength > REQUEST_BODY_LIMIT) {
      request.resume();
      reject(Object.assign(new Error('Request too large.'), { statusCode: 413 }));
      return;
    }
    const chunks = [];
    let size = 0;
    let rejected = false;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > REQUEST_BODY_LIMIT) {
        rejected = true;
        request.resume();
        reject(Object.assign(new Error('Request too large.'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (rejected) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid request.'), { statusCode: 400 }));
      }
    });
    request.on('error', () => reject(Object.assign(new Error('Invalid request.'), { statusCode: 400 })));
  });
}

function createRateLimiter({ limit = 12, windowMs = 60_000, now = Date.now } = {}) {
  const buckets = new Map();
  return (address) => {
    const timestamp = now();
    let bucket = buckets.get(address);
    if (!bucket || timestamp - bucket.startedAt >= windowMs) bucket = { startedAt: timestamp, count: 0 };
    bucket.count += 1;
    buckets.set(address, bucket);
    if (buckets.size > 100) {
      for (const [key, value] of buckets) if (timestamp - value.startedAt >= windowMs) buckets.delete(key);
    }
    return bucket.count <= limit;
  };
}

function applySecurityHeaders(response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
}

function requestIsLoopback(request) {
  return request.socket.remoteAddress === '127.0.0.1' || request.socket.remoteAddress === '::ffff:127.0.0.1';
}

function createInvitationManagerServer({
  secret = process.env.INVITATION_TOKEN_SECRET || '',
  publicBaseUrl = process.env.PUBLIC_BASE_URL || '',
  pool = null,
  now = Date.now,
  rateLimit = {}
} = {}) {
  const baseUrl = managerBaseUrl(publicBaseUrl);
  const secretConfigured = /^[\da-fA-F]{64}$/.test(secret);
  const allowGenerate = createRateLimiter({ ...rateLimit, now });
  let server;

  server = http.createServer(async (request, response) => {
    applySecurityHeaders(response);
    response.setHeader('Cache-Control', 'no-store, max-age=0');

    const port = server.address()?.port;
    const expectedHost = `127.0.0.1:${port}`;
    const expectedOrigin = `http://${expectedHost}`;
    if (!requestIsLoopback(request) || request.headers.host !== expectedHost) {
      response.writeHead(403).end();
      return;
    }
    const origin = request.headers.origin;
    const fetchSite = request.headers['sec-fetch-site'];
    if ((origin && origin !== expectedOrigin) || (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
      response.writeHead(403).end();
      return;
    }

    let pathname;
    try {
      pathname = new URL(request.url, expectedOrigin).pathname;
    } catch {
      response.writeHead(400).end();
      return;
    }

    if (pathname === '/api/status') {
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET');
        sendJson(response, 405, { error: 'Metode tidak didukung.' });
        return;
      }
      sendJson(response, 200, {
        maxInvitations: 150,
        secretConfigured,
        publicUrlConfigured: Boolean(baseUrl),
        canGenerate: secretConfigured && Boolean(baseUrl),
        ...(pool ? { registeredGuestNames: (await pool.query("SELECT guest_id AS \"guestId\", guest_name AS \"guestName\" FROM guests WHERE invitation_status <> 'void' ORDER BY created_at, id")).rows } : {})
      });
      return;
    }

    if (pathname === '/api/generate') {
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST');
        sendJson(response, 405, { error: 'Metode tidak didukung.' });
        return;
      }
      if (!origin || origin !== expectedOrigin) {
        sendJson(response, 403, { error: 'Asal permintaan tidak diizinkan.' });
        request.resume();
        return;
      }
      if (!allowGenerate(request.socket.remoteAddress || 'loopback')) {
        sendJson(response, 429, { error: 'Terlalu banyak permintaan. Coba lagi sebentar.' });
        request.resume();
        return;
      }
      if (String(request.headers['content-type'] || '').toLowerCase().split(';', 1)[0].trim() !== 'application/json') {
        sendJson(response, 415, { error: 'Format permintaan tidak didukung.' });
        request.resume();
        return;
      }
      if (!secretConfigured || !baseUrl) {
        sendJson(response, 503, { error: 'Konfigurasi secret atau URL publik belum tersedia.' });
        request.resume();
        return;
      }

      let body;
      try {
        body = await readJsonBody(request);
      } catch (error) {
        sendJson(response, error.statusCode || 400, { error: 'Permintaan tidak valid atau terlalu besar.' });
        return;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(response, 400, { error: 'Format data undangan tidak valid.' });
        return;
      }

      let guests;
      try {
        guests = validateGuestBatch(body.guests);
      } catch (error) {
        sendJson(response, 400, { error: error.message });
        return;
      }

      try {
        const seenTokens = new Set();
        const created = guests.map(({ guestId, guestName }) => {
          const token = issueInvitation({ guestId, guestName }, secret, now());
          if (seenTokens.has(token)) throw new Error('Token collision.');
          seenTokens.add(token);
          if (!validateInvitationToken(token, secret, now()).valid) throw new Error('Token validation failed.');
          return {
            guestId,
            guestName: guestName.trim().normalize('NFC'),
            invitationUrl: `${baseUrl}/#/undangan/${token}`
          };
        });
        sendJson(response, 200, { invitations: created });
      } catch {
        sendJson(response, 500, { error: 'Token tidak dapat dibuat. Periksa konfigurasi lokal.' });
      }
      return;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const file = STATIC_FILES.get(pathname);
    if (!file) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    const [filename, contentType] = file;
    let stat;
    try {
      stat = await fs.promises.stat(filename);
      if (!stat.isFile()) throw new Error('Not a file.');
    } catch {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': 'no-store, max-age=0'
    });
    if (request.method === 'HEAD') response.end();
    else fs.createReadStream(filename).pipe(response);
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;

  return server;
}

module.exports = { REQUEST_BODY_LIMIT, createInvitationManagerServer, managerBaseUrl };
