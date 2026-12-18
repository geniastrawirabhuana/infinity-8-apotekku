'use strict';

const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');
const fs = require('node:fs');
const path = require('node:path');
const { createEventPool } = require('./lib/event-db');
const { clientAddress } = require('./lib/client-address');
const { DEFAULT_CONFIG, myRsvp, myRsvpByShortCode, publicMessages, readSettings, resolveInvitation, rsvpAvailability, submitRsvp } = require('./lib/event-public-api');

const ROOT = __dirname;
const MAX_BODY_BYTES = 8192;
const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp'
};
const PUBLIC_ROOT_FILES = new Set(['index.html', 'styles.css', 'app.js', 'lib/rundown-state.js']);
const API_RESPONSE_INVALID = JSON.stringify({ valid: false, guest: null });

function proxyAdminRequest(request, response) {
  const targetBase = process.env.ADMIN_PROXY_URL || '';
  if (!targetBase) return false;
  let target;
  try { target = new URL(targetBase); } catch { return false; }
  const incoming = new URL(request.url, 'http://localhost');
  if (incoming.pathname !== '/admin' && !incoming.pathname.startsWith('/admin/')) return false;
  if (incoming.pathname === '/admin') {
    response.writeHead(308, { Location: `/admin/${incoming.search}`, 'Cache-Control': 'no-store' });
    response.end();
    return true;
  }
  const suffix = incoming.pathname.slice('/admin'.length) || '/';
  const targetPath = `${suffix}${incoming.search}`;
  const headers = { ...request.headers };
  delete headers.host;
  delete headers['x-forwarded-host'];
  delete headers['x-forwarded-proto'];
  delete headers['x-forwarded-port'];
  headers.host = request.headers.host || '';
  headers['x-forwarded-host'] = request.headers.host || '';
  headers['x-forwarded-proto'] = 'https';
  headers['x-forwarded-port'] = '443';
  const transport = target.protocol === 'https:' ? https : http;
  const proxy = transport.request({ protocol: target.protocol, hostname: target.hostname, port: target.port || undefined, method: request.method, path: targetPath, headers }, (upstream) => {
    const outHeaders = { ...upstream.headers };
    if (Array.isArray(outHeaders['set-cookie'])) {
      outHeaders['set-cookie'] = outHeaders['set-cookie'].map((value) => {
        // __Host- cookies are rejected by browsers unless Path is exactly "/".
        // They remain host-only and secure, so exposing the cookie value to the
        // public application is prevented by HttpOnly and ignored server-side.
        if (/^__Host-/u.test(value)) return value;
        return value.replace(/Path=\//giu, 'Path=/admin/');
      });
    }
    if (outHeaders.location && outHeaders.location.startsWith('/')) outHeaders.location = `/admin${outHeaders.location}`;
    response.writeHead(upstream.statusCode || 502, outHeaders);
    upstream.pipe(response);
  });
  proxy.on('error', () => { if (!response.headersSent) response.writeHead(502, { 'Cache-Control': 'no-store' }); response.end('Admin service unavailable'); });
  request.pipe(proxy);
  return true;
}

function applySecurityHeaders(response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; media-src 'self' blob:; frame-src https://www.google.com https://drive.google.com https://docs.google.com https://drive.usercontent.google.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, max-age=0',
    Pragma: 'no-cache',
    Expires: '0'
  });
  response.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/gu, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function replaceElementTextById(html, id, value) {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const pattern = new RegExp(`(<[^>]+\\bid="${escapedId}"[^>]*>)[\\s\\S]*?(<\\/[^>]+>)`, 'u');
  return html.replace(pattern, (_match, open, close) => `${open}${value}${close}`);
}

function requestAddress(request) {
  return clientAddress(request);
}

function createRateLimiter({ limit = 30, windowMs = 60_000, now = Date.now, maxClients = 10_000 } = {}) {
  const clients = new Map();
  return (address) => {
    const timestamp = now();
    let record = clients.get(address);
    if (!record || timestamp - record.startedAt >= windowMs) record = { startedAt: timestamp, count: 0 };
    record.count += 1;
    clients.set(address, record);
    if (clients.size > maxClients) {
      for (const [key, value] of clients) {
        if (timestamp - value.startedAt >= windowMs) clients.delete(key);
      }
      while (clients.size > maxClients) clients.delete(clients.keys().next().value);
    }
    return record.count <= limit;
  };
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const declaredLength = Number(request.headers['content-length'] || 0);
    if (declaredLength > MAX_BODY_BYTES) {
      request.resume();
      reject(Object.assign(new Error('Request body too large.'), { statusCode: 413 }));
      return;
    }
    const chunks = [];
    let size = 0;
    let rejected = false;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejected = true;
        request.resume();
        reject(Object.assign(new Error('Request body too large.'), { statusCode: 413 }));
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

function resolveStaticFile(pathname) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decodedPath.includes('\0') || decodedPath.includes('\\')) return null;
  const normalized = path.posix.normalize(`/${decodedPath}`).replace(/^\/+/, '');
  if (normalized.startsWith('..') || normalized.split('/').some((part) => part.startsWith('.'))) return null;
  if (PUBLIC_ROOT_FILES.has(normalized)) return path.join(ROOT, normalized);
  if (!normalized.startsWith('assets/')) return null;
  const resolved = path.resolve(ROOT, normalized);
  if (!resolved.startsWith(`${path.resolve(ROOT, 'assets')}${path.sep}`)) return null;
  return resolved;
}

function createAppServer({ secret = process.env.INVITATION_TOKEN_SECRET || '', now = Date.now, rateLimit = {}, pool = createEventPool() } = {}) {
  const allowRequest = createRateLimiter({ ...rateLimit, now });
  const allowRsvp = createRateLimiter({ limit: 12, windowMs: 60_000, now });
  const allowInvitationPath = createRateLimiter({ limit: 30, windowMs: 60_000, now });
  return http.createServer(async (request, response) => {
    applySecurityHeaders(response);
    if (proxyAdminRequest(request, response)) return;
    let pathname;
    try {
      pathname = new URL(request.url, 'http://localhost').pathname;
    } catch {
      response.writeHead(400).end();
      return;
    }

    if (pathname === '/healthz') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' }).end();
        return;
      }
      response.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': 2,
        'Cache-Control': 'no-store, max-age=0'
      });
      if (request.method === 'HEAD') response.end();
      else response.end('ok');
      return;
    }

    const shortPath = /^\/u\/((?:[a-z0-9]+(?:-[a-z0-9]+)*|(?:[a-z0-9-]{1,48}-)?[A-Za-z0-9_-]{16}))$/u.exec(pathname);
    // Every URL below /u is an invitation lookup. Invalid, deleted, or unknown
    // slugs must never fall through and render the public invitation homepage.
    const isInvitationPath = pathname.startsWith('/u/');
    if (pathname === '/undangan-telah-berakhir') {
      if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' }).end(); return; }
      try {
        const html = await fs.promises.readFile(path.join(ROOT, 'expired.html'), 'utf8');
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' });
        response.end(request.method === 'HEAD' ? undefined : html);
      } catch {
        response.writeHead(503, { 'Cache-Control': 'no-store' }).end();
      }
      return;
    }
    if (isInvitationPath) {
      if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' }).end(); return; }
      if (!allowInvitationPath(requestAddress(request))) { response.writeHead(429, { 'Cache-Control': 'no-store', 'Retry-After': '60' }).end('Terlalu banyak permintaan. Coba lagi nanti.'); return; }
      const sendNotFound = async () => {
        const template = await fs.promises.readFile(path.join(ROOT, 'expired.html'), 'utf8');
        const html = template
          .replace(/<title>[\s\S]*?<\/title>/u, '<title>Undangan Tidak Ditemukan · INFINITY 8</title>')
          .replace(/<h1>[\s\S]*?<\/h1>/u, '<h1>Undangan Tidak Ditemukan</h1>')
          .replace(/<p>Masa berlaku undangan ini[\s\S]*?<\/p>/u, '<p>Tautan undangan ini tidak ditemukan atau sudah tidak aktif.</p>');
        response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' });
        response.end(request.method === 'HEAD' ? undefined : html);
      };
      if (!shortPath) {
        try { await sendNotFound(); } catch { response.writeHead(503, { 'Cache-Control': 'no-store' }).end(); }
        return;
      }
      if (!pool) { response.writeHead(503, { 'Cache-Control': 'no-store' }).end('Undangan sementara tidak tersedia.'); return; }
      try {
        const result = await pool.query(`SELECT g.guest_name, s.expires_at, s.is_name_slug FROM invitation_short_links s JOIN guests g ON g.id = s.guest_ref
          WHERE s.code = $1 AND g.invitation_status <> 'void'`, [shortPath[1]]);
        if (!result.rows.length) { await sendNotFound(); return; }
        if (new Date(result.rows[0].expires_at).getTime() <= now()) {
          const expired = await fs.promises.readFile(path.join(ROOT, 'expired.html'), 'utf8');
          response.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(expired), 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' });
          response.end(request.method === 'HEAD' ? undefined : expired);
          return;
        }
        const template = await fs.promises.readFile(path.join(ROOT, 'index.html'), 'utf8');
        const safeName = escapeHtml(result.rows[0].guest_name);
        let personalized = replaceElementTextById(replaceElementTextById(template, 'cover-guest-name', safeName), 'guest-name', safeName);
        if (result.rows[0].is_name_slug) {
          personalized = personalized.replace(/<input id="rsvp-name"([^>]*)>/u, (_match, attributes) => {
            const safeAttributes = attributes.replace(/\sreadonly(?:="[^"]*")?/giu, '').replace(/\svalue="[^"]*"/giu, '').replace(/\sautocomplete="[^"]*"/giu, '');
            return `<input id="rsvp-name"${safeAttributes} value="${safeName}" autocomplete="off" readonly aria-readonly="true">`;
          });
        }
        let html = personalized
          .replace('<html lang="id"', `<html lang="id" data-invitation-code="${shortPath[1]}" data-invitation-type="${result.rows[0].is_name_slug ? 'name' : 'legacy'}"`);
        if (process.env.NODE_ENV === 'development') html = html.replace('<html lang="id"', '<html lang="id" data-development-preview="true"');
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' });
        response.end(request.method === 'HEAD' ? undefined : html);
      } catch {
        response.writeHead(503, { 'Cache-Control': 'no-store' }).end('Undangan sementara tidak tersedia.');
      }
      return;
    }

    if (pathname === '/api/invitations/resolve') {
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST');
        sendJson(response, 405, API_RESPONSE_INVALID);
        return;
      }
      if (!allowRequest(requestAddress(request))) {
        sendJson(response, 429, API_RESPONSE_INVALID);
        request.resume();
        return;
      }
      if (!String(request.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
        sendJson(response, 415, API_RESPONSE_INVALID);
        request.resume();
        return;
      }
      let body;
      try {
        body = await readJsonBody(request);
      } catch (error) {
        sendJson(response, error.statusCode || 400, API_RESPONSE_INVALID);
        return;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
        !((typeof body.token === 'string' && body.token) || (typeof body.code === 'string' && body.code))) {
        sendJson(response, 400, API_RESPONSE_INVALID);
        return;
      }
      try {
        const result = await resolveInvitation(pool, { token: body.token, code: body.code }, secret, now());
        sendJson(response, 200, result);
      } catch {
        sendJson(response, 503, API_RESPONSE_INVALID);
      }
      return;
    }

    if (pathname === '/api/website-content' || pathname === '/api/guestbook/config' || pathname === '/api/guestbook/messages' || pathname === '/api/rsvp/me' || pathname === '/api/rsvp/status' || pathname === '/api/rsvp') {
      if (!pool) {
        sendJson(response, 503, { error: 'Layanan sementara tidak tersedia.', config: pathname === '/api/guestbook/config' ? DEFAULT_CONFIG : undefined });
        request.resume();
        return;
      }
      const expected = pathname === '/api/rsvp' ? 'POST' : 'GET';
      if (request.method !== expected) {
        sendJson(response, 405, { error: 'Method tidak didukung.' });
        request.resume();
        return;
      }
      try {
        if (pathname === '/api/website-content') {
          const content = await pool.query('SELECT published FROM website_content_state WHERE singleton = true');
          sendJson(response, 200, { published: Boolean(content.rows[0]?.published), content: content.rows[0]?.published || null, serverNow: new Date(now()).toISOString() });
        } else if (pathname === '/api/guestbook/config') {
          const config = await readSettings(pool);
          sendJson(response, 200, { guestbookEnabled: config.guestbookEnabled, maxMessageLength: config.maxMessageLength,
            maxAttendanceCount: config.maxAttendanceCount, publicPageSize: 5 });
        } else if (pathname === '/api/guestbook/messages') {
          const cursor = new URL(request.url, 'http://localhost').searchParams.get('cursor');
          sendJson(response, 200, await publicMessages(pool, cursor));
        } else if (pathname === '/api/rsvp/status') {
          if (!allowRsvp(requestAddress(request))) {
            sendJson(response, 429, { error: 'Terlalu banyak permintaan. Coba lagi nanti.' });
            request.resume();
            return;
          }
          const auth = String(request.headers.authorization || '');
          const token = /^Bearer ([A-Za-z\d._-]{1,4096})$/.exec(auth)?.[1];
          const code = new URL(request.url, 'http://localhost').searchParams.get('code');
          if ((!token && !code) || (token && code)) sendJson(response, 401, { error: 'Undangan tidak valid.' });
          else {
            const state = await rsvpAvailability(pool, { token, code }, secret, now());
            sendJson(response, state.statusCode || 200, state);
          }
        } else if (pathname === '/api/rsvp/me') {
          const auth = String(request.headers.authorization || '');
          const token = /^Bearer ([A-Za-z\d._-]{1,4096})$/.exec(auth)?.[1];
          const code = new URL(request.url, 'http://localhost').searchParams.get('code');
          const submissionId = String(request.headers['x-rsvp-submission-id'] || '');
          if ((!token && !code) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(submissionId)) sendJson(response, 401, { error: 'Undangan tidak valid.' });
          else {
            const result = token ? await myRsvp(pool, token, secret, now(), submissionId) : await myRsvpByShortCode(pool, code, now(), submissionId);
            sendJson(response, result.statusCode || 200, result);
          }
        } else {
          if (!allowRsvp(requestAddress(request))) {
            sendJson(response, 429, { error: 'Terlalu banyak permintaan. Coba lagi nanti.' });
            request.resume();
            return;
          }
          if (String(request.headers['content-type'] || '').toLowerCase().split(';', 1)[0].trim() !== 'application/json') {
            sendJson(response, 415, { error: 'Format permintaan tidak didukung.' });
            request.resume();
            return;
          }
          const body = await readJsonBody(request);
          const result = await submitRsvp(pool, body, secret, now());
          sendJson(response, result.statusCode || 200, result);
        }
      } catch (error) {
        const clientError = error.statusCode === 400 || error.statusCode === 413;
        sendJson(response, clientError ? error.statusCode : 503, { error: clientError ? 'Permintaan tidak valid atau terlalu besar.' : 'Layanan RSVP sementara tidak tersedia.' });
      }
      return;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const filename = pathname === '/' ? path.join(ROOT, 'index.html') : resolveStaticFile(pathname);
    if (!filename) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Not found');
      return;
    }
    let stat;
    try {
      stat = await fs.promises.stat(filename);
      if (!stat.isFile()) throw new Error('Not a file.');
    } catch {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Not found');
      return;
    }
    if (pathname === '/' && process.env.NODE_ENV === 'development') {
      const html = (await fs.promises.readFile(filename, 'utf8')).replace('<html lang="id"', '<html lang="id" data-development-preview="true"');
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), 'Cache-Control': 'no-store' });
      response.end(request.method === 'HEAD' ? undefined : html);
      return;
    }
    response.writeHead(200, {
      'Content-Type': MIME_TYPES[path.extname(filename).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': path.basename(filename) === 'index.html' ? 'no-store' : 'public, max-age=300'
    });
    if (request.method === 'HEAD') response.end();
    else fs.createReadStream(filename).pipe(response);
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const server = createAppServer();
  server.listen(port, '0.0.0.0', () => process.stdout.write(`INFINITY 8 invitation server listening on port ${port}\n`));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }
}

module.exports = { createAppServer, MAX_BODY_BYTES };
