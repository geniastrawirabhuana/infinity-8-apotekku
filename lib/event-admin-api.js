'use strict';

const { withTransaction } = require('./event-db');
const { previewImport, parseCsv, validateGuestBatch, normalizeGuestPhone, normalizeDistributionPicName } = require('./invitation-manager-core');
const { issueInvitation, validateInvitationClaims } = require('./invitations');
const { reserveNameSlug } = require('./name-invitation-slugs');
const { tokenDigest } = require('./event-public-api');
const { validateWebsiteContent } = require('./website-content');
const { lockEventDataMutation, readInvitationTokenEpoch } = require('./event-data-reset');
const { INVITATION_EXPIRY_SETTING, parseStoredExpiry, parseWitaExpiry, readDefaultInvitationExpiry, witaParts } = require('./invitation-expiry');
const { DEFAULT_WHATSAPP_INVITATION_TEMPLATE, exportCaptionsCsv, exportCaptionsXlsx, hasDamagedUnicode, prepareInvitationRows, validateWhatsAppTemplate } = require('./whatsapp-captions');
const { parseExcelGuestCsv, buildXlsx } = require('./xlsx-workbook');
const { hashPasswordAsync } = require('./invitation-manager-auth');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = new Set(['pending', 'published', 'hidden', 'rejected', 'deleted']);
const SETTINGS = new Set(['guestbook_enabled', 'publication_mode', 'max_message_length', 'messages_per_guest', 'max_attendance_count']);
const SHORT_CODE = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*|(?:[a-z0-9-]{1,48}-)?[A-Za-z0-9_-]{16})$/u;
const CONTROL_CHARACTERS_TEST = /[\u0000-\u001F\u007F-\u009F]/u;

function checkedWebsiteContent(value) {
  try { return validateWebsiteContent(value); }
  catch (error) { error.statusCode = 400; throw error; }
}

function mergeWebsiteContent(base, incoming) {
  if (!base || typeof base !== 'object' || Array.isArray(base)) return incoming;
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return base;
  const result = { ...base };
  for (const [key, value] of Object.entries(incoming)) {
    result[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? mergeWebsiteContent(base[key], value)
      : value;
  }
  return result;
}

function integerParam(value, fallback, max = 100) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 ? Math.min(number, max) : fallback;
}

function safeCsvCell(value) {
  let text = String(value ?? '');
  if (/^[\t\r ]*[=+@-]/u.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function normalizeImportName(value) {
  return String(value ?? '').normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('id-ID');
}

function searchablePhone(value) {
  const text = String(value ?? '').trim();
  return /^[+()\d\s.-]+$/u.test(text) ? text.replace(/\D/gu, '') : '';
}

function distributionRows(source) {
  const rows = parseCsv(source);
  if (!rows.length) throw new Error('File tidak berisi data.');
  const header = rows[0].map((value) => value.trim().normalize('NFC').toLocaleLowerCase('id-ID'));
  const hasHeader = header.some((value) => ['nama perusahaan', 'nama penerima', 'guestname'].includes(value));
  const nameIndex = hasHeader ? header.findIndex((value) => ['nama perusahaan', 'nama penerima', 'guestname'].includes(value)) : 0;
  const guestIdIndex = hasHeader ? header.findIndex((value) => ['guest id', 'guestid', 'id tamu'].includes(value)) : -1;
  const picIndex = hasHeader ? header.findIndex((value) => value === 'pic') : 1;
  const phoneIndex = hasHeader ? header.findIndex((value) => ['no telp', 'no. telp', 'nomor telepon', 'no telepon', 'phone', 'no whatsapp'].includes(value)) : 2;
  const grouped = new Map();
  const invalid = [];
  for (const [index, fields] of rows.slice(hasHeader ? 1 : 0).entries()) {
    const rowNumber = index + (hasHeader ? 2 : 1);
    const name = String(fields[nameIndex] || '').normalize('NFC').trim().replace(/\s+/gu, ' ');
    if (!name || name.length > 80 || CONTROL_CHARACTERS_TEST.test(name)) { invalid.push({ name: name || `(baris ${rowNumber})`, rowNumber, action: 'INVALID', reason: 'Nama kosong, terlalu panjang, atau mengandung karakter kontrol.' }); continue; }
    let phoneNumber = '';
    try { phoneNumber = normalizeGuestPhone(phoneIndex >= 0 ? fields[phoneIndex] || '' : ''); }
    catch (error) { invalid.push({ name, rowNumber, action: 'INVALID', reason: `Nomor tidak valid: ${error.message}` }); continue; }
    let pic = '';
    try { pic = picIndex >= 0 && String(fields[picIndex] || '').trim() ? checkedPicName(fields[picIndex]).name : ''; }
    catch (error) { invalid.push({ name, rowNumber, action: 'INVALID', reason: `PIC tidak valid: ${error.message}` }); continue; }
    const key = normalizeImportName(name);
    const item = { name, pic, phoneNumber, ...(guestIdIndex >= 0 && fields[guestIdIndex]?.trim() ? { guestId: fields[guestIdIndex].trim() } : {}), rowNumber, duplicateRows: [] };
    if (grouped.has(key)) {
      const previous = grouped.get(key);
      if (previous.pic !== pic || previous.phoneNumber !== phoneNumber || (previous.guestId || item.guestId) && previous.guestId !== item.guestId) {
        previous.action = 'CONFLICT'; previous.reason = `Nama duplikat memiliki identitas atau kontak berbeda (baris ${previous.rowNumber} dan ${rowNumber}).`;
        previous.matches = []; previous.duplicateRows.push(rowNumber); continue;
      }
      previous.duplicateRows.push(rowNumber);
    } else grouped.set(key, item);
  }
  if (!grouped.size && !invalid.length) throw new Error('File tidak memiliki baris nama.');
  return [...grouped.values(), ...invalid];
}

async function buildSmartImportPreview(pool, source, lockRows = false) {
  const items = distributionRows(source);
  const existing = await pool.query(`SELECT g.id, g.guest_id, g.guest_name, g.phone_number, COALESCE(p.pic_name, g.distribution_pic, '') AS pic,
    g.distribution_status, g.invitation_status FROM guests g LEFT JOIN distribution_pics p ON p.id = g.distribution_pic_id ORDER BY g.created_at, g.id${lockRows ? ' FOR UPDATE OF g' : ''}`);
  const rows = items.map((item) => {
    if (item.action === 'INVALID' || item.action === 'CONFLICT') return item;
    const sameName = existing.rows.filter((guest) => normalizeImportName(guest.guest_name) === normalizeImportName(item.name));
    const matchingId = item.guestId ? existing.rows.find((guest) => guest.guest_id === item.guestId) : null;
    if (item.guestId && (!matchingId || normalizeImportName(matchingId.guest_name) !== normalizeImportName(item.name) || matchingId.invitation_status === 'void')) {
      return { ...item, action: 'CONFLICT', reason: matchingId ? 'Guest ID tidak cocok dengan nama atau undangan berstatus void.' : 'Guest ID tidak terdaftar.', matches: sameName.filter((guest) => guest.invitation_status !== 'void').map((guest) => ({ id: guest.id, guestId: guest.guest_id, name: guest.guest_name, pic: guest.pic, phoneNumber: guest.phone_number })) };
    }
    if (matchingId) {
      const changes = { pic: item.pic && item.pic !== matchingId.pic ? { old: matchingId.pic, new: item.pic } : null,
        phoneNumber: item.phoneNumber && item.phoneNumber !== matchingId.phone_number ? { old: matchingId.phone_number || '', new: item.phoneNumber } : null };
      return { ...item, action: changes.pic || changes.phoneNumber ? 'UPDATE' : 'UNCHANGED', guestId: matchingId.guest_id, guestUuid: matchingId.id, changes, picExisting: matchingId.pic || '', phoneExisting: matchingId.phone_number || '', phoneChanged: Boolean(changes.phoneNumber), distributionStatus: matchingId.distribution_status };
    }
    const matches = sameName.filter((guest) => guest.invitation_status !== 'void');
    if (matches.length > 1) return { ...item, action: 'CONFLICT', reason: 'Beberapa undangan aktif memiliki nama yang sama.', matches: matches.map((guest) => ({ id: guest.id, guestId: guest.guest_id, name: guest.guest_name, pic: guest.pic, phoneNumber: guest.phone_number })) };
    if (!matches.length) return sameName.length
      ? { ...item, action: 'CONFLICT', reason: 'Undangan bernama sama berstatus void atau nonaktif.', matches: [] }
      : { ...item, action: 'NEW' };
    const guest = matches[0];
    const incomingPic = item.pic && item.pic !== guest.pic ? item.pic : '';
    const changes = { pic: incomingPic ? { old: guest.pic, new: incomingPic } : null,
      phoneNumber: item.phoneNumber && item.phoneNumber !== guest.phone_number ? { old: guest.phone_number || '', new: item.phoneNumber } : null };
    return { ...item, action: changes.pic || changes.phoneNumber ? 'UPDATE' : 'UNCHANGED', guestId: guest.guest_id, guestUuid: guest.id, changes, picExisting: guest.pic || '', phoneExisting: guest.phone_number || '', phoneChanged: Boolean(changes.phoneNumber), distributionStatus: guest.distribution_status };
  });
  const counts = Object.fromEntries(['NEW', 'UPDATE', 'UNCHANGED', 'CONFLICT', 'INVALID'].map((action) => [action, rows.filter((row) => row.action === action).length]));
  const activeCount = existing.rows.filter((guest) => guest.invitation_status !== 'void').length;
  return { rows, counts, totalRows: items.reduce((sum, item) => sum + 1 + item.duplicateRows.length, 0), additionalQuota: counts.NEW, availableQuota: Math.max(0, 150 - activeCount),
    remainingQuota: Math.max(0, 150 - activeCount - counts.NEW), warnings: rows.filter((row) => row.phoneChanged).map((row) => ({ name: row.name, old: row.changes.phoneNumber.old, new: row.changes.phoneNumber.new })) };
}

function smartImportSnapshot(preview) {
  return preview.rows.map((row) => [row.action, row.guestUuid || null, row.changes || null, row.picExisting ?? null, row.phoneExisting ?? null, row.matches?.map((match) => [match.id, match.guestId, match.phoneNumber || '', match.pic || '']) || []]);
}

function csv(rows, columns) {
  return '\uFEFF' + [columns.join(','), ...rows.map((row) => columns.map((column) => safeCsvCell(row[column])).join(','))].join('\r\n') + '\r\n';
}

function stringifyUnicodeSafeJson(value) {
  return JSON.stringify(value).replace(/[^\x00-\x7F]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

async function audit(client, admin, action, targetType, targetId, previous, next) {
  await client.query(`INSERT INTO admin_audit_logs (admin_identifier, action, target_type, target_id, previous_state, new_state)
    VALUES ($1, $2, $3, $4, $5, $6)`, [admin, action, targetType, targetId, previous || null, next || null]);
}

function checkedPicName(value) {
  try { return normalizeDistributionPicName(value); }
  catch (error) { throw Object.assign(error, { statusCode: 400 }); }
}

async function insertOrFindPic(client, name) {
  const normalized = checkedPicName(name);
  await client.query(`INSERT INTO distribution_pics (pic_name, normalized_name) VALUES ($1, $2)
    ON CONFLICT (normalized_name) DO NOTHING`, [normalized.name, normalized.normalizedName]);
  const row = await client.query('SELECT id, pic_name, normalized_name, is_active FROM distribution_pics WHERE normalized_name = $1 FOR UPDATE', [normalized.normalizedName]);
  return row.rows[0];
}

async function moderate(pool, admin, id, status) {
  if (!UUID.test(id) || !STATUSES.has(status)) return { statusCode: 400, error: 'Status atau ID tidak valid.' };
  return withTransaction(pool, async (client) => {
    await lockEventDataMutation(client);
    const current = await client.query('SELECT id, status FROM guestbook_messages WHERE id = $1 FOR UPDATE', [id]);
    if (!current.rows.length) return { statusCode: 404, error: 'Ucapan tidak ditemukan.' };
    const old = current.rows[0].status;
    if (old === 'deleted' && status !== 'pending') return { statusCode: 409, error: 'Pulihkan ucapan dahulu.' };
    await client.query(`UPDATE guestbook_messages SET status = $2, updated_at = now(), moderated_at = now(), moderated_by = $3,
      published_at = CASE WHEN $2::varchar = 'published' THEN now() ELSE published_at END,
      deleted_at = CASE WHEN $2 = 'deleted' THEN now() ELSE NULL END WHERE id = $1`, [id, status, admin]);
    await audit(client, admin, 'moderate', 'guestbook_message', id, { status: old }, { status });
    return { updated: true, status };
  });
}

async function handleAdminApi({ request, response, pathname, pool, session, auth, username, secret, publicBaseUrl = '', sendJson, readJsonBody, sameOriginMutation, resetRateLimiter, resetAddressRateLimiter, passwordChangeLimiter, getClientAddress = () => '', refreshSession = () => {} }) {
  if (!pathname.startsWith('/api/admin/')) return false;
  if (!session) { sendJson(response, 401, { error: 'Autentikasi diperlukan.' }); request.resume(); return true; }
  if (!pool) { sendJson(response, 503, { error: 'Database belum tersedia.' }); request.resume(); return true; }
  const url = new URL(request.url, 'https://manager.invalid');
  const mutating = !['GET', 'HEAD'].includes(request.method);
  if (mutating && (!sameOriginMutation(request) || !auth.verifyCsrf(session, request.headers['x-csrf-token']))) {
    sendJson(response, 403, { error: 'Permintaan tidak dapat diproses.' }); request.resume(); return true;
  }
  let body;
  if (mutating) {
    if (String(request.headers['content-type'] || '').split(';', 1)[0].toLowerCase() !== 'application/json') {
      sendJson(response, 415, { error: 'Format permintaan tidak didukung.' }); request.resume(); return true;
    }
    try { body = await readJsonBody(request, ['/api/admin/guests/import-preview', '/api/admin/distribution/import-preview', '/api/admin/guests/import-preview-smart', '/api/admin/guests/import', '/api/admin/distribution/import-report'].includes(pathname) ? 1_500_000 : 128 * 1024); }
    catch { sendJson(response, 400, { error: 'Permintaan tidak valid atau terlalu besar.' }); return true; }
  }
  if (pathname !== '/api/admin/change-password') {
    refreshSession(session);
  }
  try {
    let result;
    if (pathname === '/api/admin/change-password' && request.method === 'POST') {
      const clearPasswordBody = () => {
        if (!body || typeof body !== 'object' || Array.isArray(body)) return;
        body.currentPassword = '';
        body.newPassword = '';
        body.confirmPassword = '';
      };
      if (passwordChangeLimiter && !passwordChangeLimiter.allow(session.id)) {
        clearPasswordBody();
        sendJson(response, 429, { error: 'Terlalu banyak percobaan. Coba lagi setelah 15 menit.' });
        return true;
      }
      const passwordBody = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      const { currentPassword, newPassword, confirmPassword } = passwordBody;
      if (typeof currentPassword !== 'string' || currentPassword.length > 256
        || typeof newPassword !== 'string' || newPassword.length < 5 || newPassword.length > 256
        || typeof confirmPassword !== 'string' || confirmPassword !== newPassword) {
        clearPasswordBody();
        sendJson(response, 400, { error: 'Periksa password saat ini, kecocokan konfirmasi, dan panjang password baru (5–256 karakter).' });
        return true;
      }
      let currentPasswordValid = false;
      try { currentPasswordValid = await auth.verifyCredentials(username, currentPassword); } catch { /* reject without logging credential material */ }
      if (!currentPasswordValid) {
        clearPasswordBody();
        sendJson(response, 403, { error: 'Password saat ini tidak valid.' });
        return true;
      }
      let replacementHash;
      try { replacementHash = await hashPasswordAsync(newPassword, 5); }
      catch {
        clearPasswordBody();
        sendJson(response, 400, { error: 'Password baru tidak memenuhi kebijakan keamanan.' });
        return true;
      }
      try {
        const updated = await withTransaction(pool, async (client) => {
          const current = await client.query('SELECT credential_version FROM admin_auth_credentials WHERE username = $1 FOR UPDATE', [username]);
          if (!current.rows.length || String(current.rows[0].credential_version) !== String(session.credentialVersion)) {
            throw Object.assign(new Error('Credential state changed.'), { statusCode: 409 });
          }
          const saved = await client.query(`UPDATE admin_auth_credentials SET password_hash = $3,
            credential_version = credential_version + 1, updated_at = now(), updated_by = $1
            WHERE username = $1 AND credential_version = $2 RETURNING credential_version`, [username, session.credentialVersion, replacementHash]);
          if (!saved.rows.length) throw Object.assign(new Error('Credential state changed.'), { statusCode: 409 });
          await audit(client, username, 'admin_password_changed', 'admin_auth_credentials', null,
            { credentialVersion: Number(session.credentialVersion) }, { credentialVersion: Number(saved.rows[0].credential_version) });
          return Number(saved.rows[0].credential_version);
        });
        auth.updateCredentials(replacementHash, updated);
        sendJson(response, 200, { changed: true }, {
          'Set-Cookie': '__Host-infinity8_manager=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0'
        });
      } catch (error) {
        sendJson(response, error.statusCode === 409 ? 409 : 503, { error: error.statusCode === 409
          ? 'Kredensial baru saja berubah. Muat ulang halaman lalu masuk kembali.'
          : 'Password tidak dapat disimpan saat ini.' });
      } finally {
        replacementHash = '';
        clearPasswordBody();
      }
      return true;
    } else if (pathname === '/api/admin/reset-data/summary' && request.method === 'GET') {
      const counts = await pool.query(`SELECT
        (SELECT count(*)::int FROM guests) AS guests,
        (SELECT count(*)::int FROM invitation_short_links) AS invitation_short_links,
        (SELECT count(*)::int FROM guest_token_claims) AS guest_token_claims,
        (SELECT count(*)::int FROM rsvp_responses) AS rsvp_responses,
        (SELECT count(*)::int FROM rsvp_responses WHERE guest_ref IS NOT NULL) AS personal_rsvp,
        (SELECT count(*)::int FROM rsvp_responses WHERE guest_ref IS NULL) AS general_rsvp,
        (SELECT count(*)::int FROM guestbook_messages) AS guestbook_messages,
        (SELECT count(*)::int FROM guestbook_messages WHERE guest_ref IS NOT NULL) AS personal_guestbook_messages,
        (SELECT count(*)::int FROM guestbook_messages WHERE guest_ref IS NULL) AS general_guestbook_messages,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'pending') AS guestbook_pending,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'published') AS guestbook_published,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'hidden') AS guestbook_hidden,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'rejected') AS guestbook_rejected,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'deleted') AS guestbook_deleted`);
      result = counts.rows[0];
    } else if (pathname === '/api/admin/invitation-expiry/summary' && request.method === 'GET') {
      const expiresAtMs = await readDefaultInvitationExpiry(pool);
      const count = await pool.query(`SELECT count(*)::int AS total,
        count(*) FILTER (WHERE s.expires_at > to_timestamp($1 / 1000.0))::int AS active,
        count(*) FILTER (WHERE s.expires_at <= to_timestamp($1 / 1000.0))::int AS expired
        FROM invitation_short_links s JOIN guests g ON g.id = s.guest_ref WHERE g.invitation_status <> 'void'`, [Date.now()]);
      result = { expiresAt: new Date(expiresAtMs).toISOString(), ...witaParts(expiresAtMs), ...{
        existingUrlCount: count.rows[0].total, activeUrlCount: count.rows[0].active, expiredUrlCount: count.rows[0].expired
      } };
    } else if (pathname === '/api/admin/invitation-expiry' && request.method === 'POST') {
      if (!body || !['all', 'new'].includes(body.scope)) throw Object.assign(new Error('Permintaan pengaturan expiry tidak valid.'), { statusCode: 400 });
      const expiresAtMs = parseWitaExpiry(body.date, body.time);
      result = await withTransaction(pool, async (client) => {
        await lockEventDataMutation(client);
        const setting = await client.query('SELECT setting_value FROM event_settings WHERE setting_key = $1 FOR UPDATE', [INVITATION_EXPIRY_SETTING]);
        if (!setting.rows.length) throw Object.assign(new Error('Pengaturan masa berlaku belum disiapkan.'), { statusCode: 409 });
        const previousExpiry = parseStoredExpiry(setting.rows[0].setting_value);
        const count = body.scope === 'all'
          ? await client.query('UPDATE invitation_short_links s SET expires_at = to_timestamp($1 / 1000.0) FROM guests g WHERE s.guest_ref = g.id AND g.invitation_status <> \'void\' RETURNING s.code', [expiresAtMs])
          : { rowCount: 0 };
        await client.query('UPDATE event_settings SET setting_value = $2, updated_at = now(), updated_by = $3 WHERE setting_key = $1', [INVITATION_EXPIRY_SETTING, new Date(expiresAtMs).toISOString(), username]);
        await audit(client, username, 'invitation_expiry_default_update', 'event_settings', null,
          { expiresAt: new Date(previousExpiry).toISOString() },
          { expiresAt: new Date(expiresAtMs).toISOString(), scope: body.scope, updatedUrlCount: count.rowCount });
        return { saved: true, scope: body.scope, expiresAt: new Date(expiresAtMs).toISOString(), ...witaParts(expiresAtMs), updatedUrlCount: count.rowCount };
      });
    } else if (pathname === '/api/admin/short-links' && request.method === 'GET') {
      const page = integerParam(url.searchParams.get('page'), 1, 100000);
      const limit = integerParam(url.searchParams.get('limit'), 25, 100);
      const search = String(url.searchParams.get('search') || '').slice(0, 80);
      const searchPhone = searchablePhone(search);
      const rows = await pool.query(`SELECT s.code, g.id AS guest_uuid, g.guest_id, g.guest_name, g.phone_number, s.created_at, s.expires_at,
        $1 || '/u/' || s.code AS invitation_url,
        CASE WHEN s.expires_at > to_timestamp($4 / 1000.0) THEN 'active' ELSE 'expired' END AS url_status,
        count(*) OVER()::int AS total
        FROM invitation_short_links s JOIN guests g ON g.id = s.guest_ref
        WHERE g.invitation_status <> 'void'
          AND ($2 = '' OR g.guest_name ILIKE '%' || $2 || '%' OR g.guest_id ILIKE '%' || $2 || '%' OR ($6 <> '' AND COALESCE(g.phone_number, '') ILIKE '%' || $6 || '%') OR s.code ILIKE '%' || $2 || '%')
        ORDER BY s.created_at DESC, s.code LIMIT $3 OFFSET $5`, [publicBaseUrl, search, limit, Date.now(), (page - 1) * limit, searchPhone]);
      result = { invitations: rows.rows, page, limit, total: rows.rows[0]?.total || 0 };
    } else if (pathname === '/api/admin/whatsapp-captions/preview' && request.method === 'POST') {
      const content = validateWebsiteContent(body?.content);
      const guest = await pool.query(`SELECT g.guest_id, g.guest_name, g.phone_number, g.invitation_status, s.expires_at,
        CASE WHEN s.code IS NULL THEN '' ELSE $1 || '/u/' || s.code END AS invitation_url
        FROM guests g LEFT JOIN LATERAL (
          SELECT code, expires_at FROM invitation_short_links
          WHERE guest_ref = g.id AND is_primary
          ORDER BY created_at DESC, code LIMIT 1
        ) s ON true
        WHERE g.invitation_status <> 'void' ORDER BY g.guest_id LIMIT 1`, [publicBaseUrl]);
      const rows = prepareInvitationRows(guest.rows, content);
      result = { preview: rows[0] || null };
    } else if (pathname === '/api/admin/whatsapp-captions' && request.method === 'GET') {
      const format = url.searchParams.get('format') || 'json';
      if (!['json', 'csv', 'xlsx'].includes(format)) throw Object.assign(new Error('Format ekspor tidak valid.'), { statusCode: 400 });
      const guestId = url.searchParams.get('guestId') || '';
      const guestIds = url.searchParams.getAll('guestIds');
      const search = String(url.searchParams.get('search') || '').slice(0, 80);
      const searchPhone = searchablePhone(search);
      if ((guestId && !/^[A-Za-z0-9_-]{1,32}$/u.test(guestId)) || guestIds.length > 150 || guestIds.some((id) => !/^[A-Za-z0-9_-]{1,32}$/u.test(id)) || (guestId && guestIds.length)) throw Object.assign(new Error('ID tamu tidak valid.'), { statusCode: 400 });
      const selectedIds = guestId ? [guestId] : guestIds.length ? [...new Set(guestIds)] : null;
      const guests = await pool.query(`SELECT g.guest_id, g.guest_name, g.phone_number, g.invitation_status, s.expires_at,
        CASE WHEN s.code IS NULL THEN '' ELSE $1 || '/u/' || s.code END AS invitation_url
        FROM guests g LEFT JOIN LATERAL (
          SELECT code, expires_at FROM invitation_short_links
          WHERE guest_ref = g.id AND is_primary
          ORDER BY created_at DESC, code LIMIT 1
        ) s ON true
        WHERE ($2::text[] IS NULL OR g.guest_id::text = ANY($2))
          AND ($3 = '' OR g.guest_name ILIKE '%' || $3 || '%' OR g.guest_id ILIKE '%' || $3 || '%' OR ($4 <> '' AND COALESCE(g.phone_number, '') ILIKE '%' || $4 || '%'))
        ORDER BY g.guest_id`, [publicBaseUrl, selectedIds, search, searchPhone]);
      const state = await pool.query('SELECT published FROM website_content_state WHERE singleton = true');
      const published = state.rows[0]?.published || {};
      const rows = prepareInvitationRows(guests.rows, published);
      if (format === 'json') {
        result = { invitations: rows, total: rows.length, ready: rows.filter((row) => row.url_status === 'active').length };
      } else {
        await pool.query('INSERT INTO admin_audit_logs (admin_identifier, action, target_type, target_id, previous_state, new_state) VALUES ($1, $2, $3, NULL, NULL, $4::jsonb)', [username, 'export_whatsapp_captions', 'invitation_short_links', JSON.stringify({ count: rows.length, format })]);
        response.writeHead(200, { 'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="infinity8-whatsapp-captions.${format}"`, 'Cache-Control': 'no-store' });
        response.end(format === 'csv' ? exportCaptionsCsv(rows) : exportCaptionsXlsx(rows));
        return true;
      }
    } else if (pathname === '/api/admin/distribution/pics' && request.method === 'GET') {
      const rows = await pool.query(`SELECT p.id, p.pic_name, p.is_active,
        count(g.id)::int AS total,
        count(g.id) FILTER (WHERE g.distribution_status = 'sent')::int AS sent,
        count(g.id) FILTER (WHERE g.distribution_status = 'not_sent')::int AS not_sent
        FROM distribution_pics p LEFT JOIN guests g ON g.distribution_pic_id = p.id AND g.invitation_status <> 'void'
        GROUP BY p.id ORDER BY p.is_active DESC, lower(p.pic_name), p.id`);
      result = { pics: rows.rows.map((row) => ({ ...row, progress: row.total ? Math.round(100 * row.sent / row.total) : 0 })) };
    } else if (pathname === '/api/admin/distribution/pics' && request.method === 'POST') {
      const normalized = checkedPicName(body?.name);
      result = await withTransaction(pool, async (client) => {
        const existing = await client.query('SELECT id, pic_name, is_active FROM distribution_pics WHERE normalized_name = $1 FOR UPDATE', [normalized.normalizedName]);
        if (existing.rows.length) {
          const pic = existing.rows[0];
          if (!pic.is_active) throw Object.assign(new Error('Nama PIC sudah terdaftar tetapi nonaktif. Aktifkan kembali melalui Kelola PIC.'), { statusCode: 409, inactivePic: { id: pic.id, name: pic.pic_name } });
          return { created: false, pic };
        }
        const inserted = await client.query(`INSERT INTO distribution_pics (pic_name, normalized_name) VALUES ($1, $2)
          RETURNING id, pic_name, is_active`, [normalized.name, normalized.normalizedName]);
        await audit(client, username, 'distribution_pic_create', 'distribution_pic', inserted.rows[0].id, null, { name: normalized.name });
        return { created: true, pic: inserted.rows[0] };
      });
    } else if (pathname.startsWith('/api/admin/distribution/pics/') && request.method === 'PATCH') {
      const id = pathname.slice('/api/admin/distribution/pics/'.length).toLowerCase();
      if (!UUID.test(id) || (body?.name === undefined && body?.active === undefined)
        || (body?.active !== undefined && typeof body.active !== 'boolean')) throw Object.assign(new Error('Perubahan PIC tidak valid.'), { statusCode: 400 });
      result = await withTransaction(pool, async (client) => {
        const selected = await client.query('SELECT id, pic_name, normalized_name, is_active FROM distribution_pics WHERE id = $1 FOR UPDATE', [id]);
        if (!selected.rows.length) throw Object.assign(new Error('PIC tidak ditemukan.'), { statusCode: 404 });
        const current = selected.rows[0];
        const nextName = body.name === undefined ? { name: current.pic_name, normalizedName: current.normalized_name } : checkedPicName(body.name);
        if (nextName.normalizedName !== current.normalized_name) {
          const conflict = await client.query('SELECT id, pic_name, is_active FROM distribution_pics WHERE normalized_name = $1 AND id <> $2', [nextName.normalizedName, id]);
          if (conflict.rows.length) throw Object.assign(new Error(`Nama PIC sudah digunakan oleh ${conflict.rows[0].pic_name}.`), { statusCode: 409 });
        }
        const active = body.active === undefined ? current.is_active : body.active;
        const updated = await client.query(`UPDATE distribution_pics SET pic_name = $2, normalized_name = $3, is_active = $4, updated_at = now()
          WHERE id = $1 RETURNING id, pic_name, is_active`, [id, nextName.name, nextName.normalizedName, active]);
        if (nextName.name !== current.pic_name) await client.query('UPDATE guests SET distribution_pic = $2, updated_at = now() WHERE distribution_pic_id = $1', [id, nextName.name]);
        await audit(client, username, active === current.is_active ? 'distribution_pic_rename' : active ? 'distribution_pic_activate' : 'distribution_pic_deactivate', 'distribution_pic', id,
          { name: current.pic_name, active: current.is_active }, { name: nextName.name, active });
        return { saved: true, pic: updated.rows[0] };
      });
    } else if (pathname.startsWith('/api/admin/distribution/pics/') && request.method === 'DELETE') {
      const id = pathname.slice('/api/admin/distribution/pics/'.length).toLowerCase();
      if (!UUID.test(id)) throw Object.assign(new Error('ID PIC tidak valid.'), { statusCode: 400 });
      result = await withTransaction(pool, async (client) => {
        const selected = await client.query('SELECT id, pic_name, is_active FROM distribution_pics WHERE id = $1 FOR UPDATE', [id]);
        if (!selected.rows.length) throw Object.assign(new Error('PIC tidak ditemukan.'), { statusCode: 404 });
        const current = selected.rows[0];
        const assignments = await client.query('SELECT 1 FROM guests WHERE distribution_pic_id = $1 LIMIT 1', [id]);
        if (assignments.rows.length) throw Object.assign(new Error('PIC memiliki riwayat undangan dan tidak dapat dihapus. Nonaktifkan PIC untuk mempertahankan riwayat distribusi.'), { statusCode: 409 });
        await audit(client, username, 'distribution_pic_delete', 'distribution_pic', id, { name: current.pic_name, active: current.is_active }, null);
        await client.query('DELETE FROM distribution_pics WHERE id = $1', [id]);
        return { deleted: true, id, name: current.pic_name };
      });
    } else if (pathname === '/api/admin/distribution/import-preview' && request.method === 'POST' && typeof body?.csv !== 'string') {
      if (!Array.isArray(body?.names) || body.names.length > 150 || body.names.some((name) => typeof name !== 'string')) throw Object.assign(new Error('Daftar PIC pada preview tidak valid.'), { statusCode: 400 });
      const normalized = [...new Map(body.names.filter((name) => name.trim()).map((name) => {
        const pic = checkedPicName(name); return [pic.normalizedName, pic];
      })).values()];
      const found = normalized.length ? await pool.query(`SELECT id, pic_name, normalized_name, is_active FROM distribution_pics
        WHERE normalized_name = ANY($1::varchar[])`, [normalized.map((pic) => pic.normalizedName)]) : { rows: [] };
      result = { inactivePics: found.rows.filter((pic) => !pic.is_active).map(({ id, pic_name }) => ({ id, name: pic_name })) };
    } else if (pathname === '/api/admin/distribution-template' && request.method === 'GET') {
      const format = url.searchParams.get('format') || 'csv';
      if (!['csv', 'xlsx'].includes(format)) throw Object.assign(new Error('Format template tidak valid.'), { statusCode: 400 });
      const rows = [['Nama Perusahaan', 'PIC', 'No Telp']];
      response.writeHead(200, { 'Content-Type': format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="template-distribusi-undangan.${format}"`, 'Cache-Control': 'no-store' });
      response.end(format === 'xlsx' ? buildXlsx(rows) : csv([], rows[0]));
      return true;
    } else if (pathname === '/api/admin/distribution' && request.method === 'GET') {
      const page = integerParam(url.searchParams.get('page'), 1, 100000);
      const limit = integerParam(url.searchParams.get('limit'), 25, 100);
      const pic = String(url.searchParams.get('pic') || 'all').slice(0, 160);
      const status = url.searchParams.get('status') || 'all';
      const search = String(url.searchParams.get('search') || '').slice(0, 80);
      const searchPhone = searchablePhone(search);
      if (!['all', 'unassigned'].includes(pic) && !UUID.test(pic)) throw Object.assign(new Error('Filter PIC tidak valid.'), { statusCode: 400 });
      if (!['all', 'sent', 'not_sent'].includes(status)) throw Object.assign(new Error('Status distribusi tidak valid.'), { statusCode: 400 });
      const where = `g.invitation_status <> 'void' AND ($1 = 'all' OR ($1 = 'unassigned' AND g.distribution_pic_id IS NULL) OR g.distribution_pic_id::text = $1)
        AND ($2 = 'all' OR g.distribution_status = $2) AND ($3 = '' OR g.guest_name ILIKE '%' || $3 || '%' OR g.guest_id ILIKE '%' || $3 || '%' OR ($7 <> '' AND COALESCE(g.phone_number, '') ILIKE '%' || $7 || '%'))`;
      const [rows, totals, pics] = await Promise.all([
        pool.query(`SELECT g.id, g.guest_id, g.guest_name, g.phone_number, COALESCE(p.pic_name, g.distribution_pic, '') AS distribution_pic,
          g.distribution_pic_id, g.distribution_status, g.distribution_sent_at,
          CASE WHEN s.code IS NULL THEN '' ELSE $4 || '/u/' || s.code END AS invitation_url, s.expires_at,
          count(*) OVER()::int AS total
          FROM guests g LEFT JOIN distribution_pics p ON p.id = g.distribution_pic_id
          LEFT JOIN LATERAL (SELECT code, expires_at FROM invitation_short_links WHERE guest_ref = g.id AND is_primary ORDER BY created_at DESC LIMIT 1) s ON true
          WHERE ${where} ORDER BY g.guest_name, g.guest_id LIMIT $5 OFFSET $6`, [pic, status, search, publicBaseUrl, limit, (page - 1) * limit, searchPhone]),
        pool.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE distribution_status = 'sent')::int AS sent,
          count(*) FILTER (WHERE distribution_status = 'not_sent')::int AS not_sent FROM guests g WHERE g.invitation_status <> 'void'
          AND ($1 = 'all' OR ($1 = 'unassigned' AND g.distribution_pic_id IS NULL) OR g.distribution_pic_id::text = $1)`, [pic]),
        pool.query(`SELECT p.id, p.pic_name, p.is_active, count(g.id)::int AS total,
          count(g.id) FILTER (WHERE g.distribution_status = 'sent')::int AS sent,
          count(g.id) FILTER (WHERE g.distribution_status = 'not_sent')::int AS not_sent
          FROM distribution_pics p LEFT JOIN guests g ON g.distribution_pic_id = p.id AND g.invitation_status <> 'void'
          GROUP BY p.id ORDER BY p.is_active DESC, lower(p.pic_name), p.id`)
      ]);
      const published = (await pool.query('SELECT published FROM website_content_state WHERE singleton = true')).rows[0]?.published || {};
      const captions = prepareInvitationRows(rows.rows, published);
      result = { invitations: captions.map((caption, index) => ({ ...caption, id: rows.rows[index].id, distribution_pic_id: rows.rows[index].distribution_pic_id || '', distribution_pic: rows.rows[index].distribution_pic || '', distribution_status: rows.rows[index].distribution_status, distribution_sent_at: rows.rows[index].distribution_sent_at })), page, limit, total: rows.rows[0]?.total || 0,
        stats: totals.rows[0], pics: pics.rows.map((row) => ({ ...row, progress: row.total ? Math.round(100 * row.sent / row.total) : 0 })) };
    } else if (pathname === '/api/admin/distribution/update' && request.method === 'PATCH') {
      const id = String(body?.id || '').toLowerCase();
      let phone = '';
      try { phone = normalizeGuestPhone(body?.phoneNumber ?? ''); }
      catch (error) { throw Object.assign(new Error(error.message), { statusCode: 400 }); }
      if ((body?.picId !== undefined && typeof body.picId !== 'string') || (body?.pic !== undefined && typeof body.pic !== 'string')) throw Object.assign(new Error('Nomor atau PIC tidak valid.'), { statusCode: 400 });
      if (!UUID.test(id)) throw Object.assign(new Error('Nomor atau PIC tidak valid.'), { statusCode: 400 });
      result = await withTransaction(pool, async (client) => {
        let assigned = null;
        if (body.picId) {
          if (!UUID.test(body.picId)) throw Object.assign(new Error('PIC tidak valid.'), { statusCode: 400 });
          const pic = await client.query('SELECT id, pic_name, is_active FROM distribution_pics WHERE id = $1', [body.picId]);
          if (!pic.rows.length) throw Object.assign(new Error('PIC tidak ditemukan.'), { statusCode: 404 });
          if (!pic.rows[0].is_active) throw Object.assign(new Error('PIC nonaktif. Aktifkan melalui Kelola PIC sebelum menugaskan.'), { statusCode: 409 });
          assigned = pic.rows[0];
        } else if (body.pic) {
          assigned = await insertOrFindPic(client, body.pic);
          if (!assigned.is_active) throw Object.assign(new Error('PIC nonaktif. Aktifkan melalui Kelola PIC sebelum menugaskan.'), { statusCode: 409 });
        }
        const saved = await client.query(`UPDATE guests SET phone_number = CASE WHEN $2 THEN NULLIF($3, '') ELSE phone_number END,
          distribution_pic_id = CASE WHEN $4 THEN $5::uuid ELSE distribution_pic_id END,
          distribution_pic = CASE WHEN $4 THEN NULLIF($6, '') ELSE distribution_pic END, updated_at = now()
          WHERE id = $1 AND invitation_status <> 'void' RETURNING guest_id`, [id, body.phoneNumber !== undefined, phone || '', body.picId !== undefined || body.pic !== undefined, assigned?.id || null, assigned?.pic_name || '']);
        if (!saved.rowCount) throw Object.assign(new Error('Undangan tidak ditemukan.'), { statusCode: 404 });
        await audit(client, username, 'distribution_contact_update', 'guest', id, null, { guestId: saved.rows[0].guest_id, hasPhone: Boolean(phone), hasPic: Boolean(assigned) });
        return { saved: true };
      });
    } else if (pathname === '/api/admin/guests/import' && request.method === 'POST' && body?.smart === true) {
      if (typeof body?.csv !== 'string' || body.csv.length > 1_400_000 || !Array.isArray(body.expected) || !Array.isArray(body.resolvedExpected)) throw Object.assign(new Error('File impor tidak valid.'), { statusCode: 400 });
      result = await withTransaction(pool, async (client) => {
        await lockEventDataMutation(client);
        await client.query('SELECT pg_advisory_xact_lock(44150)');
        const validAfter = await readInvitationTokenEpoch(client);
        const invitationExpiry = await readDefaultInvitationExpiry(client);
        const issuedAt = Math.max(Date.now(), validAfter);
        if (invitationExpiry <= issuedAt) throw Object.assign(new Error('Atur masa berlaku URL baru ke waktu yang masih akan datang.'), { statusCode: 409 });
        const fresh = await buildSmartImportPreview(client, body.csv, true);
        const resolutions = Array.isArray(body.resolutions) ? body.resolutions : [];
        const conflictRows = fresh.rows.filter((item) => item.action === 'CONFLICT' && item.matches?.length);
        if (resolutions.length !== conflictRows.length || new Set(resolutions.map((choice) => choice.rowNumber)).size !== resolutions.length) throw Object.assign(new Error('Resolusi konflik tidak lengkap.'), { statusCode: 409 });
        for (const choice of resolutions) {
          const row = fresh.rows.find((item) => item.rowNumber === choice.rowNumber && item.action === 'CONFLICT');
          if (!row) throw Object.assign(new Error('Resolusi konflik tidak cocok dengan preview.'), { statusCode: 409 });
          if (choice.choice === 'exclude') { row.action = 'EXCLUDED'; continue; }
          const match = row.matches?.find((item) => item.id === choice.choice);
          if (!match) throw Object.assign(new Error('Pilih undangan existing yang valid atau keluarkan baris.'), { statusCode: 409 });
          row.guestId = match.guestId; row.guestUuid = match.id; row.action = 'UPDATE';
          row.picExisting = match.pic || ''; row.phoneExisting = match.phoneNumber || '';
          row.changes = { pic: row.pic && row.pic !== match.pic ? { old: match.pic, new: row.pic } : null,
            phoneNumber: row.phoneNumber && row.phoneNumber !== match.phoneNumber ? { old: match.phoneNumber || '', new: row.phoneNumber } : null };
          row.phoneChanged = Boolean(row.changes.phoneNumber);
        }
        const fieldActions = Array.isArray(body.fieldActions) ? body.fieldActions : [];
        if (new Set(fieldActions.map((item) => `${item.rowNumber}:${item.field}`)).size !== fieldActions.length) throw Object.assign(new Error('Pilihan field duplikat.'), { statusCode: 409 });
        for (const selection of fieldActions) {
          const row = fresh.rows.find((item) => item.rowNumber === selection.rowNumber && ['UPDATE', 'UNCHANGED'].includes(item.action));
          if (!row && fresh.rows.some((item) => item.rowNumber === selection.rowNumber && item.action === 'EXCLUDED')) continue;
          if (!row || !['pic', 'phoneNumber'].includes(selection.field) || !['keep', 'use', 'clear'].includes(selection.action)) throw Object.assign(new Error('Pilihan field impor tidak valid.'), { statusCode: 409 });
          const field = selection.field;
          const old = field === 'pic' ? row.picExisting || '' : row.phoneExisting || '';
          const incoming = field === 'pic' ? row.pic : row.phoneNumber;
          const value = selection.action === 'keep' ? old : selection.action === 'clear' ? '' : incoming;
          row.changes ||= { pic: null, phoneNumber: null };
          row.changes[field] = value === old ? null : { old, new: value, action: selection.action };
          row[field === 'pic' ? 'nextPic' : 'nextPhone'] = value;
        }
        for (const row of fresh.rows) {
          if (row.guestUuid && row.changes) {
            row.nextPic ??= row.pic || row.picExisting || '';
            row.nextPhone ??= row.phoneNumber || row.phoneExisting || '';
            row.action = row.changes.pic || row.changes.phoneNumber ? 'UPDATE' : 'UNCHANGED';
            row.phoneChanged = Boolean(row.changes.phoneNumber);
          }
        }
        const excludedRows = Array.isArray(body.excludedRows) ? body.excludedRows : [];
        if (new Set(excludedRows).size !== excludedRows.length) throw Object.assign(new Error('Baris yang dikeluarkan duplikat.'), { statusCode: 409 });
        const mustExclude = fresh.rows.filter((row) => row.action === 'INVALID' || (row.action === 'CONFLICT' && !row.matches?.length));
        if (mustExclude.some((row) => !excludedRows.includes(row.rowNumber))) throw Object.assign(new Error('Data invalid atau konflik nama harus diperbaiki atau dikeluarkan eksplisit.'), { statusCode: 409 });
        for (const rowNumber of excludedRows) {
          const row = fresh.rows.find((item) => item.rowNumber === rowNumber && (item.action === 'INVALID' || (item.action === 'CONFLICT' && !item.matches?.length)));
          if (!row) throw Object.assign(new Error('Baris yang dikeluarkan tidak valid.'), { statusCode: 409 });
          row.action = 'EXCLUDED';
        }
        if (fresh.rows.some((row) => row.action === 'CONFLICT' || row.action === 'INVALID')) throw Object.assign(new Error('Selesaikan konflik atau keluarkan data tidak valid.'), { statusCode: 409 });
        const current = await buildSmartImportPreview(client, body.csv, true);
        if (JSON.stringify(smartImportSnapshot(current)) !== JSON.stringify(body.expected)) throw Object.assign(new Error('Preview tidak berlaku. Unggah ulang file.'), { statusCode: 409 });
        if (JSON.stringify(fresh.rows.map((row) => row.action === 'EXCLUDED' ? ['EXCLUDED', null, null] : [row.action, row.guestUuid || null, row.changes || null])) !== JSON.stringify(body.resolvedExpected)) throw Object.assign(new Error('Resolusi konflik berubah. Perbarui preview.'), { statusCode: 409 });
        if (fresh.rows.filter((row) => row.action === 'NEW').length > fresh.availableQuota) throw Object.assign(new Error('Kuota tidak mencukupi.'), { statusCode: 409 });
        const report = { created: [], updated: [], unchanged: [], excluded: resolutions.filter((choice) => choice.choice === 'exclude').length + excludedRows.length, newPics: [], resend: [] };
        for (const row of fresh.rows) {
          if (row.action === 'EXCLUDED') continue;
          if (row.action === 'UNCHANGED') { report.unchanged.push({ name: row.name, guestId: row.guestId, pic: row.pic, phoneNumber: row.phoneNumber }); continue; }
          if (row.action === 'NEW') {
            const guestId = await client.query("SELECT 'G' || lpad(n::text,3,'0') AS guest_id FROM generate_series(1,150) n WHERE NOT EXISTS (SELECT 1 FROM guests WHERE guest_id='G'||lpad(n::text,3,'0')) ORDER BY n LIMIT 1");
            if (!guestId.rows.length) throw Object.assign(new Error('Kuota habis.'), { statusCode: 409 });
            const oldPic = row.pic ? await client.query('SELECT id, is_active FROM distribution_pics WHERE normalized_name=$1 FOR UPDATE', [checkedPicName(row.pic).normalizedName]) : { rows: [] };
            const pic = row.pic ? await insertOrFindPic(client, row.pic) : null;
            if (pic && !pic.is_active) throw Object.assign(new Error(`PIC ${pic.pic_name} nonaktif.`), { statusCode: 409 });
            const token = issueInvitation({ guestId: guestId.rows[0].guest_id, guestName: row.name }, secret, issuedAt, invitationExpiry);
            const saved = await client.query('INSERT INTO guests (guest_id,guest_name,phone_number,distribution_pic,distribution_pic_id,token_digest) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
              [guestId.rows[0].guest_id, row.name, row.phoneNumber || null, pic?.pic_name || null, pic?.id || null, tokenDigest(token)]);
            const guestUuid = saved.rows[0].id;
            const slug = await reserveNameSlug(client, guestUuid, row.name);
            await client.query(`INSERT INTO invitation_short_links (code,guest_ref,expires_at,is_primary,is_name_slug)
              VALUES ($1,$2,to_timestamp($3 / 1000.0),true,true)`, [slug, guestUuid, invitationExpiry]);
            await audit(client, username, 'guest_create', 'guest', guestUuid, null, { guestId: guestId.rows[0].guest_id, guestName: row.name, source: 'smart_import' });
            report.created.push({ name: row.name, guestId: guestId.rows[0].guest_id, guestUuid, invitationUrl: `${publicBaseUrl}/u/${slug}`, pic: pic?.pic_name || '', phoneNumber: row.phoneNumber });
            if (pic && !oldPic.rows.length && !report.newPics.includes(pic.pic_name)) report.newPics.push(pic.pic_name);
            continue;
          }
          const found = await client.query("SELECT id,guest_id,guest_name,phone_number,distribution_pic,distribution_pic_id,distribution_status,distribution_sent_at FROM guests WHERE id=$1 AND invitation_status <> 'void' FOR UPDATE", [row.guestUuid]);
          if (!found.rows.length) throw Object.assign(new Error('Undangan berubah sejak preview.'), { statusCode: 409 });
          const guest = found.rows[0];
          const picRequested = Boolean(row.changes.pic && row.nextPic);
          const oldPic = picRequested ? await client.query('SELECT id, is_active FROM distribution_pics WHERE normalized_name=$1 FOR UPDATE', [checkedPicName(row.nextPic).normalizedName]) : { rows: [] };
          const pic = picRequested ? await insertOrFindPic(client, row.nextPic) : null;
          if (pic && !pic.is_active) throw Object.assign(new Error(`PIC ${pic.pic_name} nonaktif.`), { statusCode: 409 });
          const phone = row.nextPhone ?? row.phoneNumber ?? guest.phone_number; const picName = row.nextPic === '' ? '' : pic?.pic_name || row.nextPic || guest.distribution_pic;
          await client.query(`UPDATE guests SET phone_number=$2::varchar,distribution_pic=$3::varchar,
            distribution_pic_id=CASE WHEN $4 THEN $5::uuid ELSE distribution_pic_id END,
            distribution_status=CASE WHEN $2::varchar IS DISTINCT FROM phone_number THEN 'not_sent' ELSE distribution_status END,
            distribution_sent_at=CASE WHEN $2::varchar IS DISTINCT FROM phone_number THEN NULL ELSE distribution_sent_at END,updated_at=now() WHERE id=$1`, [guest.id, phone || null, picName || null, Boolean(row.changes.pic), picName ? (pic?.id || guest.distribution_pic_id) : null]);
          await audit(client, username, 'smart_import_update', 'guest', guest.id,
            { guestId: guest.guest_id, guestName: guest.guest_name, phoneNumber: guest.phone_number, distributionPic: guest.distribution_pic, distributionStatus: guest.distribution_status, distributionSentAt: guest.distribution_sent_at },
            { guestId: guest.guest_id, guestName: guest.guest_name, phoneNumber: phone, distributionPic: picName, distributionStatus: row.phoneChanged ? 'not_sent' : guest.distribution_status,
              distributionSentAt: row.phoneChanged ? null : guest.distribution_sent_at });
          report.updated.push({ name: guest.guest_name, guestId: guest.guest_id, oldPic: guest.distribution_pic || '', pic: picName || '', oldPhone: guest.phone_number || '', phoneNumber: phone || '' });
          if (pic && !oldPic.rows.length && !report.newPics.includes(pic.pic_name)) report.newPics.push(pic.pic_name);
          if (row.phoneChanged) report.resend.push(guest.guest_id);
        }
        await audit(client, username, 'smart_guest_import', 'guests', null, null, { created: report.created.length, updated: report.updated.length, unchanged: report.unchanged.length, excluded: report.excluded, resend: report.resend });
        return report;
      });
    } else if (pathname === '/api/admin/distribution/assign' && request.method === 'POST') {
      if (!Array.isArray(body?.ids) || body.ids.length < 1 || body.ids.length > 150 || body.ids.some((id) => typeof id !== 'string' || !UUID.test(id))) throw Object.assign(new Error('Pilihan undangan tidak valid.'), { statusCode: 400 });
      const ids = [...new Set(body.ids.map((id) => id.toLowerCase()))];
      if ((body.picId !== undefined && typeof body.picId !== 'string') || (body.pic !== undefined && typeof body.pic !== 'string')) throw Object.assign(new Error('Nama PIC tidak valid.'), { statusCode: 400 });
      result = await withTransaction(pool, async (client) => {
        let assigned = null;
        if (body.picId) {
          if (!UUID.test(body.picId)) throw Object.assign(new Error('PIC tidak valid.'), { statusCode: 400 });
          const picRow = await client.query('SELECT id, pic_name, is_active FROM distribution_pics WHERE id = $1', [body.picId]);
          if (!picRow.rows.length) throw Object.assign(new Error('PIC tidak ditemukan.'), { statusCode: 404 });
          if (!picRow.rows[0].is_active) throw Object.assign(new Error('PIC nonaktif. Aktifkan melalui Kelola PIC sebelum menugaskan.'), { statusCode: 409 });
          assigned = picRow.rows[0];
        } else if (body.pic) {
          assigned = await insertOrFindPic(client, body.pic);
          if (!assigned.is_active) throw Object.assign(new Error('PIC nonaktif. Aktifkan melalui Kelola PIC sebelum menugaskan.'), { statusCode: 409 });
        }
        const updated = await client.query(`UPDATE guests SET distribution_pic_id = $2::uuid, distribution_pic = NULLIF($3, ''), updated_at = now()
          WHERE id = ANY($1::uuid[]) AND invitation_status <> 'void' RETURNING id`, [ids, assigned?.id || null, assigned?.pic_name || '']);
        if (updated.rowCount !== ids.length) throw Object.assign(new Error('Sebagian undangan tidak ditemukan. Muat ulang daftar.'), { statusCode: 409 });
        await audit(client, username, 'distribution_pic_assign', 'guest', null, null, { count: updated.rowCount, picId: assigned?.id || null, pic: assigned?.pic_name || null });
        return { updated: updated.rowCount };
      });
    } else if (pathname === '/api/admin/distribution/status' && request.method === 'PATCH') {
      if (!Array.isArray(body?.ids) || body.ids.length < 1 || body.ids.length > 150 || body.ids.some((id) => typeof id !== 'string' || !UUID.test(id)) || typeof body.sent !== 'boolean' || (body.source && !['manual', 'copy_url', 'copy_caption', 'whatsapp_open'].includes(body.source))) throw Object.assign(new Error('Pilihan status distribusi tidak valid.'), { statusCode: 400 });
      const ids = [...new Set(body.ids.map((id) => id.toLowerCase()))];
      const source = body.source || 'manual';
      result = await withTransaction(pool, async (client) => {
        const found = await client.query(`SELECT id, guest_id, distribution_status, distribution_sent_at FROM guests
          WHERE id = ANY($1::uuid[]) AND invitation_status <> 'void' FOR UPDATE`, [ids]);
        if (found.rowCount !== ids.length) throw Object.assign(new Error('Sebagian undangan tidak ditemukan. Muat ulang daftar.'), { statusCode: 409 });
        let changed = 0;
        for (const guest of found.rows) {
          const nextStatus = body.sent ? 'sent' : 'not_sent';
          const statusChanged = guest.distribution_status !== nextStatus;
          if (statusChanged) {
            const updated = await client.query(`UPDATE guests SET distribution_status = $2,
              distribution_sent_at = CASE WHEN $2::varchar = 'sent' THEN now() ELSE NULL END, updated_at = now() WHERE id = $1`, [guest.id, nextStatus]);
            changed += updated.rowCount;
          }
          if (statusChanged || source !== 'manual') {
            const action = source === 'copy_url' ? 'distribution_url_copied' : source === 'copy_caption' ? 'distribution_caption_copied' : source === 'whatsapp_open' ? 'distribution_whatsapp_opened' : body.sent ? 'distribution_mark_sent' : 'distribution_mark_not_sent';
            await audit(client, username, action, 'guest', guest.id,
              { guestId: guest.guest_id, distributionStatus: guest.distribution_status, distributionSentAt: guest.distribution_sent_at, source },
              { guestId: guest.guest_id, distributionStatus: nextStatus, distributionSentAt: statusChanged && body.sent ? 'now' : body.sent ? guest.distribution_sent_at : null, source });
          }
        }
        return { updated: changed, unchanged: ids.length - changed };
      });
    } else if (pathname === '/api/admin/distribution/export' && request.method === 'GET') {
      const format = url.searchParams.get('format') || 'csv';
      if (!['csv', 'xlsx'].includes(format)) throw Object.assign(new Error('Format ekspor tidak valid.'), { statusCode: 400 });
      const pic = String(url.searchParams.get('pic') || 'all').slice(0, 160);
      const status = url.searchParams.get('status') || 'all';
      const search = String(url.searchParams.get('search') || '').slice(0, 80);
      const searchPhone = searchablePhone(search);
      if (!['all', 'unassigned'].includes(pic) && !UUID.test(pic)) throw Object.assign(new Error('Filter PIC tidak valid.'), { statusCode: 400 });
      if (!['all', 'sent', 'not_sent'].includes(status)) throw Object.assign(new Error('Status distribusi tidak valid.'), { statusCode: 400 });
      const rows = await pool.query(`SELECT g.guest_id, g.guest_name, COALESCE(p.pic_name, g.distribution_pic, '') AS distribution_pic, COALESCE(g.phone_number, '') AS phone_number,
        COALESCE(s.code, '') AS alias, g.distribution_status, g.distribution_sent_at
        FROM guests g LEFT JOIN LATERAL (SELECT code FROM invitation_short_links WHERE guest_ref = g.id AND is_primary ORDER BY created_at DESC LIMIT 1) s ON true
        LEFT JOIN distribution_pics p ON p.id = g.distribution_pic_id
        WHERE g.invitation_status <> 'void' AND ($1 = 'all' OR ($1 = 'unassigned' AND g.distribution_pic_id IS NULL) OR g.distribution_pic_id::text = $1)
          AND ($2 = 'all' OR g.distribution_status = $2) AND ($3 = '' OR g.guest_name ILIKE '%' || $3 || '%' OR g.guest_id ILIKE '%' || $3 || '%' OR ($4 <> '' AND COALESCE(g.phone_number, '') ILIKE '%' || $4 || '%'))
        ORDER BY g.guest_name`, [pic, status, search, searchPhone]);
      const columns = ['Guest ID', 'Nama Perusahaan', 'PIC', 'No Telp', 'URL Undangan', 'Status Pengiriman', 'Waktu Terkirim'];
      const values = rows.rows.map((row) => [row.guest_id, row.guest_name, row.distribution_pic, row.phone_number, row.alias ? `${publicBaseUrl}/u/${row.alias}` : '', row.distribution_status === 'sent' ? 'Terkirim' : 'Belum dikirim', row.distribution_sent_at || '']);
      const data = [columns, ...values];
      await audit(pool, username, 'distribution_export', 'guests', null, null, { count: rows.rowCount, format });
      response.writeHead(200, { 'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="laporan-distribusi-undangan.${format}"`, 'Cache-Control': 'no-store' });
      response.end(format === 'csv' ? csv(values.map((value) => Object.fromEntries(columns.map((column, index) => [column, value[index]]))), columns) : buildXlsx(data));
      return true;
    } else if (pathname === '/api/admin/short-links/expiry' && request.method === 'POST') {
      if (!body || !Array.isArray(body.codes) || body.codes.length < 1 || body.codes.length > 100
        || body.codes.some((code) => typeof code !== 'string' || !SHORT_CODE.test(code))
        || new Set(body.codes).size !== body.codes.length || !['replace', 'extend'].includes(body.mode)) {
        throw Object.assign(new Error('Pilihan URL atau masa berlaku tidak valid.'), { statusCode: 400 });
      }
      const expiresAtMs = parseWitaExpiry(body.date, body.time);
      result = await withTransaction(pool, async (client) => {
        await lockEventDataMutation(client);
        const current = await client.query(`SELECT s.code, s.expires_at FROM invitation_short_links s JOIN guests g ON g.id = s.guest_ref
          WHERE s.code = ANY($1) AND g.invitation_status <> 'void' FOR UPDATE OF s`, [body.codes]);
        if (current.rows.length !== body.codes.length) throw Object.assign(new Error('Satu atau lebih URL tidak aktif atau tidak ditemukan.'), { statusCode: 409 });
        if (body.mode === 'extend' && current.rows.some((row) => new Date(row.expires_at).getTime() >= expiresAtMs)) {
          throw Object.assign(new Error('Tanggal perpanjangan harus lebih lama daripada masa berlaku setiap URL yang dipilih.'), { statusCode: 409 });
        }
        const updated = await client.query(`UPDATE invitation_short_links SET expires_at = to_timestamp($2 / 1000.0)
          WHERE code = ANY($1) RETURNING code`, [body.codes, expiresAtMs]);
        await audit(client, username, 'invitation_expiry_url_update', 'invitation_short_links', null,
          { count: current.rows.length }, { count: updated.rowCount, expiresAt: new Date(expiresAtMs).toISOString(), mode: body.mode });
        return { saved: true, updatedUrlCount: updated.rowCount, expiresAt: new Date(expiresAtMs).toISOString(), ...witaParts(expiresAtMs) };
      });
    } else if (pathname === '/api/admin/reset-data' && request.method === 'POST') {
      if ((resetRateLimiter && !resetRateLimiter.allow(session.id))
        || (resetAddressRateLimiter && !resetAddressRateLimiter.allow(getClientAddress(request)))) {
        throw Object.assign(new Error('Rate limited.'), { statusCode: 429 });
      }
      if (!body || !['invitations', 'rsvp', 'guestbook', 'all'].includes(body.category)
        || body.confirmation !== 'RESET' || typeof body.password !== 'string' || body.password.length > 256) {
        throw Object.assign(new Error('Invalid reset confirmation.'), { statusCode: 400 });
      }
      let passwordValid = false;
      try { passwordValid = await auth.verifyCredentials(username, body.password); } catch { /* reject without logging credentials */ }
      body.password = '';
      if (!passwordValid) throw Object.assign(new Error('Invalid administrator password.'), { statusCode: 403 });
      const outcome = await pool.query('SELECT reset_event_transaction($1, $2) AS deleted_counts', [body.category, username]);
      result = { reset: true, category: body.category, deleted: outcome.rows[0].deleted_counts };
    } else if (pathname === '/api/admin/dashboard' && request.method === 'GET') {
      const counts = await pool.query(`SELECT
        (SELECT count(*)::int FROM guests WHERE invitation_status <> 'void') AS invitations,
        (SELECT count(*)::int FROM guests WHERE invitation_status <> 'void' AND distribution_status = 'sent') AS distribution_sent,
        (SELECT count(*)::int FROM guests WHERE invitation_status <> 'void' AND distribution_status = 'not_sent') AS distribution_not_sent,
        (SELECT count(*)::int FROM invitation_short_links s JOIN guests g ON g.id = s.guest_ref WHERE g.invitation_status <> 'void' AND s.expires_at > now()) AS generated_urls,
        (SELECT COALESCE(sum(guest_count), 0)::int FROM rsvp_responses WHERE attendance_status = 'attending') AS attending,
        (SELECT count(*)::int FROM rsvp_responses WHERE attendance_status = 'attending') AS attending_responses,
        (SELECT count(*)::int FROM rsvp_responses WHERE attendance_status = 'not_attending') AS not_attending,
        (SELECT count(DISTINCT guest_ref)::int FROM rsvp_responses WHERE guest_ref IS NOT NULL) AS confirmed_invitations,
        (SELECT count(*)::int FROM guestbook_messages) AS messages,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'published') AS published,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'pending') AS pending,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'hidden') AS hidden,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'rejected') AS rejected,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'deleted') AS deleted,
        (SELECT setting_value FROM event_settings WHERE setting_key = 'publication_mode') AS publication_mode`);
      result = counts.rows[0];
      result.unconfirmed = Math.max(0, result.invitations - result.confirmed_invitations);
      result.confirmationPercent = result.invitations ? Math.round(100 * result.confirmed_invitations / result.invitations) : 0;
      const event = await pool.query("SELECT published->'event' AS event FROM website_content_state WHERE singleton = true");
      result.event = event.rows[0]?.event || null;
    } else if (pathname === '/api/admin/guests' && request.method === 'GET') {
      const page = integerParam(url.searchParams.get('page'), 1, 100000);
      const limit = integerParam(url.searchParams.get('limit'), 25, 100);
      const search = String(url.searchParams.get('search') || '').slice(0, 80);
      const searchPhone = searchablePhone(search);
      const rows = await pool.query(`SELECT g.id, g.guest_id, g.guest_name, g.phone_number, g.invitation_status, g.created_at,
        r.attendance_status, r.updated_at AS rsvp_updated_at FROM guests g LEFT JOIN LATERAL
        (SELECT attendance_status, updated_at FROM rsvp_responses WHERE guest_ref = g.id ORDER BY updated_at DESC, id DESC LIMIT 1) r ON true
        WHERE g.invitation_status <> 'void' AND ($1 = '' OR g.guest_name ILIKE '%' || $1 || '%' OR g.guest_id ILIKE '%' || $1 || '%' OR ($4 <> '' AND COALESCE(g.phone_number, '') ILIKE '%' || $4 || '%'))
        ORDER BY g.created_at DESC, g.id DESC LIMIT $2 OFFSET $3`, [search, limit, (page - 1) * limit, searchPhone]);
      result = { guests: rows.rows, page, limit };
    } else if (pathname === '/api/admin/guests/names' && request.method === 'GET') {
      const rows = await pool.query("SELECT guest_id AS \"guestId\", guest_name AS \"guestName\" FROM guests WHERE invitation_status <> 'void' ORDER BY created_at, id");
      result = { guests: rows.rows };
    } else if (pathname === '/api/admin/guests/delete' && request.method === 'POST') {
      if (!Array.isArray(body?.ids) || body.ids.length < 1 || body.ids.length > 100 || body.ids.some((id) => typeof id !== 'string' || !UUID.test(id))) throw Object.assign(new Error('Pilihan undangan tidak valid.'), { statusCode: 400 });
      const ids = [...new Set(body.ids.map((id) => id.toLowerCase()))];
      result = await withTransaction(pool, async (client) => {
        await lockEventDataMutation(client);
        const found = await client.query(`SELECT id, guest_id, guest_name, invitation_status FROM guests
          WHERE id = ANY($1::uuid[]) AND invitation_status <> 'void' ORDER BY id FOR UPDATE`, [ids]);
        if (found.rows.length !== ids.length) return { statusCode: 409, error: 'Sebagian pilihan tidak ditemukan atau sudah dinonaktifkan. Muat ulang daftar.' };
        const related = await client.query(`SELECT g.id,
          (SELECT count(*)::int FROM rsvp_responses WHERE guest_ref = g.id) AS rsvp,
          (SELECT count(*)::int FROM guestbook_messages WHERE guest_ref = g.id) AS messages
          FROM guests g WHERE g.id = ANY($1::uuid[])`, [ids]);
        await client.query("UPDATE guests SET invitation_status = 'void', updated_at = now() WHERE id = ANY($1::uuid[])", [ids]);
        const counts = new Map(related.rows.map((row) => [String(row.id), { rsvp: row.rsvp, messages: row.messages }]));
        for (const guest of found.rows) await audit(client, username, 'guest_invitation_void', 'guest', guest.id,
          { guestId: guest.guest_id, guestName: guest.guest_name, invitationStatus: guest.invitation_status },
          { invitationStatus: 'void', retainedRsvp: counts.get(String(guest.id))?.rsvp || 0, retainedMessages: counts.get(String(guest.id))?.messages || 0 });
        return { deleted: true, deletedCount: found.rows.length, guests: found.rows.map((guest) => ({ id: guest.id, guestId: guest.guest_id })) };
      });
    } else if (/^\/api\/admin\/guests\/[A-Za-z0-9_-]{1,128}$/u.test(pathname) && request.method === 'DELETE') {
      const guestId = pathname.split('/').at(-1);
      result = await withTransaction(pool, async (client) => {
        await lockEventDataMutation(client);
        const found = await client.query(`SELECT id, guest_id, guest_name, invitation_status FROM guests
          WHERE guest_id = $1 AND invitation_status <> 'void' ORDER BY created_at, id FOR UPDATE`, [guestId]);
        if (!found.rows.length) return { statusCode: 404, error: 'Undangan tidak ditemukan atau sudah dihapus.' };
        if (found.rows.length !== 1) return { statusCode: 409, error: 'ID tamu memiliki data ganda; undangan tidak diubah.' };
        const guest = found.rows[0];
        const related = await client.query(`SELECT
          (SELECT count(*)::int FROM rsvp_responses WHERE guest_ref = $1) AS rsvp,
          (SELECT count(*)::int FROM guestbook_messages WHERE guest_ref = $1) AS messages`, [guest.id]);
        await client.query("UPDATE guests SET invitation_status = 'void', updated_at = now() WHERE id = $1", [guest.id]);
        await audit(client, username, 'guest_invitation_void', 'guest', guest.id,
          { guestId: guest.guest_id, guestName: guest.guest_name, invitationStatus: guest.invitation_status },
          { invitationStatus: 'void', retainedRsvp: related.rows[0].rsvp, retainedMessages: related.rows[0].messages });
        return { deleted: true, guestId: guest.guest_id, retained: related.rows[0] };
      });
    } else if (pathname === '/api/admin/rsvp' && request.method === 'GET') {
      const page = integerParam(url.searchParams.get('page'), 1, 100000);
      const status = url.searchParams.get('status') || 'all';
      if (!['all', 'attending', 'not_attending', 'unconfirmed'].includes(status)) throw Object.assign(new Error('Invalid status.'), { statusCode: 400 });
      const pic = url.searchParams.get('pic') || 'all';
      if (!['all', 'unassigned'].includes(pic) && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pic)) throw Object.assign(new Error('Invalid PIC.'), { statusCode: 400 });
      const search = String(url.searchParams.get('search') || '').slice(0, 80);
      const searchPhone = searchablePhone(search);
      const sort = url.searchParams.get('sort') === 'oldest' ? 'ASC' : 'DESC';
      const rows = status === 'unconfirmed'
        ? await pool.query(`SELECT NULL::uuid AS id, g.guest_id, g.guest_name, g.guest_name AS invitation_guest_name,
            g.distribution_pic,
            g.invitation_status, NULL::varchar AS attendance_status, NULL::timestamptz AS updated_at,
            NULL::varchar AS invitation_source, NULL::integer AS guest_count, 0::int AS message_count
            FROM guests g LEFT JOIN rsvp_responses r ON r.guest_ref = g.id WHERE r.id IS NULL AND g.invitation_status <> 'void'
              AND ($1 = '' OR g.guest_name ILIKE '%' || $1 || '%' OR g.guest_id ILIKE '%' || $1 || '%' OR ($3 <> '' AND COALESCE(g.phone_number, '') ILIKE '%' || $3 || '%'))
              AND ($4 = 'all' OR ($4 = 'unassigned' AND g.distribution_pic_id IS NULL) OR g.distribution_pic_id::text = $4)
            ORDER BY g.created_at ${sort}, g.id ${sort} LIMIT 25 OFFSET $2`, [search, (page - 1) * 25, searchPhone, pic])
        : await pool.query(`SELECT r.id, g.guest_id, COALESCE(r.submitter_name, g.guest_name) AS guest_name,
            g.guest_name AS invitation_guest_name, g.distribution_pic, g.invitation_status, r.attendance_status, r.updated_at,
            r.invitation_source, r.guest_count,
            (SELECT count(*)::int FROM guestbook_messages m WHERE
              (r.submission_id IS NOT NULL AND m.submission_id = r.submission_id)
              OR (r.submission_id IS NULL AND m.submission_id IS NULL AND m.guest_ref = r.guest_ref)) AS message_count
            FROM rsvp_responses r LEFT JOIN guests g ON r.guest_ref = g.id
            WHERE ($1 = 'all' OR r.attendance_status = $1)
              AND ($5 = 'all' OR ($5 = 'unassigned' AND g.distribution_pic_id IS NULL) OR g.distribution_pic_id::text = $5)
              AND ($2 = '' OR COALESCE(r.submitter_name, g.guest_name) ILIKE '%' || $2 || '%' OR g.guest_name ILIKE '%' || $2 || '%' OR g.guest_id ILIKE '%' || $2 || '%' OR ($4 <> '' AND COALESCE(g.phone_number, '') ILIKE '%' || $4 || '%'))
            ORDER BY r.updated_at ${sort}, r.id ${sort} LIMIT 25 OFFSET $3`, [status, search, (page - 1) * 25, searchPhone, pic]);
      const [duplicateCount, statsResult] = await Promise.all([
        pool.query(`SELECT count(*)::int AS count FROM (
          SELECT guest_ref FROM rsvp_responses WHERE guest_ref IS NOT NULL GROUP BY guest_ref HAVING count(*) > 1
        ) duplicate_guests`),
        pool.query(`SELECT
          (SELECT count(*)::int FROM rsvp_responses r LEFT JOIN guests g ON r.guest_ref = g.id
            WHERE r.attendance_status = 'attending'
              AND ($1 = 'all' OR ($1 = 'unassigned' AND g.distribution_pic_id IS NULL) OR g.distribution_pic_id::text = $1)) AS attending_responses,
          (SELECT count(*)::int FROM rsvp_responses r LEFT JOIN guests g ON r.guest_ref = g.id
            WHERE r.attendance_status = 'not_attending'
              AND ($1 = 'all' OR ($1 = 'unassigned' AND g.distribution_pic_id IS NULL) OR g.distribution_pic_id::text = $1)) AS not_attending,
          (SELECT count(*)::int FROM guests g LEFT JOIN rsvp_responses r ON r.guest_ref = g.id
            WHERE r.id IS NULL AND g.invitation_status <> 'void'
              AND ($1 = 'all' OR ($1 = 'unassigned' AND g.distribution_pic_id IS NULL) OR g.distribution_pic_id::text = $1)) AS unconfirmed,
          (SELECT COALESCE(sum(r.guest_count), 0)::int FROM rsvp_responses r LEFT JOIN guests g ON r.guest_ref = g.id
            WHERE r.attendance_status = 'attending'
              AND ($1 = 'all' OR ($1 = 'unassigned' AND g.distribution_pic_id IS NULL) OR g.distribution_pic_id::text = $1)) AS total_attending_guests`, [pic])
      ]);
      result = { responses: rows.rows, page, duplicateGuestCount: duplicateCount.rows[0].count, stats: statsResult.rows[0] };
    } else if (pathname === '/api/admin/guestbook/messages' && request.method === 'GET') {
      const page = integerParam(url.searchParams.get('page'), 1, 100000);
      const status = url.searchParams.get('status') || 'all';
      if (status !== 'all' && !STATUSES.has(status)) throw Object.assign(new Error('Invalid status.'), { statusCode: 400 });
      const search = String(url.searchParams.get('search') || '').slice(0, 80);
      const searchPhone = searchablePhone(search);
      const from = url.searchParams.get('from') || null;
      const to = url.searchParams.get('to') || null;
      if ([from, to].some((value) => value && !/^\d{4}-\d{2}-\d{2}$/.test(value))) throw Object.assign(new Error('Invalid date.'), { statusCode: 400 });
      const sort = url.searchParams.get('sort') === 'oldest' ? 'ASC' : 'DESC';
      const rows = await pool.query(`SELECT m.id, m.guest_name, g.guest_id, m.invitation_source, m.message, m.status, m.created_at,
        m.published_at, m.moderated_at, m.moderated_by FROM guestbook_messages m LEFT JOIN guests g ON g.id = m.guest_ref
        WHERE ($1 = 'all' OR m.status = $1) AND ($2 = '' OR m.guest_name ILIKE '%' || $2 || '%' OR COALESCE(g.guest_id, '') ILIKE '%' || $2 || '%' OR m.message ILIKE '%' || $2 || '%' OR ($6 <> '' AND COALESCE(g.phone_number, '') ILIKE '%' || $6 || '%'))
          AND ($4::date IS NULL OR m.created_at >= $4::date) AND ($5::date IS NULL OR m.created_at < $5::date + interval '1 day')
        ORDER BY m.created_at ${sort}, m.id ${sort} LIMIT 25 OFFSET $3`, [status, search, (page - 1) * 25, from, to, searchPhone]);
      result = { messages: rows.rows, page };
    } else if (pathname === '/api/admin/settings' && request.method === 'GET') {
      const rows = await pool.query('SELECT setting_key, setting_value FROM event_settings ORDER BY setting_key');
      result = Object.fromEntries(rows.rows.map((row) => [row.setting_key, row.setting_value]));
    } else if (pathname === '/api/admin/settings' && request.method === 'PATCH') {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('Invalid settings.'), { statusCode: 400 });
      const entries = Object.entries(body);
      if (!entries.length || entries.some(([key]) => !SETTINGS.has(key))) throw Object.assign(new Error('Invalid settings.'), { statusCode: 400 });
      for (const [key, value] of entries) {
        if (key === 'publication_mode' && !['auto', 'manual'].includes(value)) throw Object.assign(new Error('Invalid settings.'), { statusCode: 400 });
        if (key === 'guestbook_enabled' && !['true', 'false'].includes(value)) throw Object.assign(new Error('Invalid settings.'), { statusCode: 400 });
        if (key === 'max_message_length' && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 500)) throw Object.assign(new Error('Invalid settings.'), { statusCode: 400 });
        if (key === 'messages_per_guest' && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 50)) throw Object.assign(new Error('Invalid settings.'), { statusCode: 400 });
        if (key === 'max_attendance_count' && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 100)) throw Object.assign(new Error('Invalid settings.'), { statusCode: 400 });
      }
      result = await withTransaction(pool, async (client) => {
        const previous = await client.query('SELECT setting_key, setting_value FROM event_settings WHERE setting_key = ANY($1) FOR UPDATE', [entries.map(([key]) => key)]);
        for (const [key, value] of entries) await client.query('UPDATE event_settings SET setting_value = $2, updated_at = now(), updated_by = $3 WHERE setting_key = $1', [key, value, username]);
        await audit(client, username, 'settings_update', 'event_settings', null, Object.fromEntries(previous.rows.map((row) => [row.setting_key, row.setting_value])), body);
        return { saved: true };
      });
    } else if (pathname === '/api/admin/website-content' && request.method === 'GET') {
      const rows = await pool.query('SELECT draft, published, updated_at, published_at FROM website_content_state WHERE singleton = true');
      const state = rows.rows[0] || { draft: {}, published: null };
      const draftTemplate = state.draft?.whatsappInvitation?.template ?? DEFAULT_WHATSAPP_INVITATION_TEMPLATE;
      result = { ...state, defaultWhatsAppTemplate: DEFAULT_WHATSAPP_INVITATION_TEMPLATE,
        draftTemplateNeedsRepair: hasDamagedUnicode(draftTemplate),
        publishedTemplateNeedsRepair: hasDamagedUnicode(state.published?.whatsappInvitation?.template || ''),
        draft: { ...(state.draft || {}), whatsappInvitation: { template: draftTemplate } } };
    } else if (pathname === '/api/admin/website-content' && request.method === 'PUT') {
      result = await withTransaction(pool, async (client) => {
        const previous = await client.query('SELECT draft FROM website_content_state WHERE singleton = true FOR UPDATE');
        const draft = checkedWebsiteContent(mergeWebsiteContent(previous.rows[0]?.draft || {}, body?.content));
        await client.query('UPDATE website_content_state SET draft = $1::jsonb, updated_at = now(), updated_by = $2 WHERE singleton = true', [JSON.stringify(draft), username]);
        await audit(client, username, 'website_content_draft_save', 'website_content', null, previous.rows[0]?.draft, { saved: true });
        return { saved: true };
      });
    } else if (pathname === '/api/admin/website-content/preview' && request.method === 'POST') {
      result = { preview: checkedWebsiteContent(body?.content) };
    } else if (pathname === '/api/admin/website-content/publish' && request.method === 'POST') {
      result = await withTransaction(pool, async (client) => {
        const current = await client.query('SELECT draft, published FROM website_content_state WHERE singleton = true FOR UPDATE');
        if (!current.rows.length) throw Object.assign(new Error('Konten website belum diinisialisasi.'), { statusCode: 409 });
        const content = checkedWebsiteContent(mergeWebsiteContent(current.rows[0].published || {}, current.rows[0].draft));
        await client.query('UPDATE website_content_state SET published = $1::jsonb, published_at = now(), published_by = $2 WHERE singleton = true', [JSON.stringify(content), username]);
        await audit(client, username, 'website_content_publish', 'website_content', null, { published: current.rows[0].published }, { published: true });
        return { published: true };
      });
    } else if (pathname === '/api/admin/audit-logs' && request.method === 'GET') {
      const page = integerParam(url.searchParams.get('page'), 1, 100000);
      const rows = await pool.query('SELECT id, admin_identifier, action, target_type, target_id, previous_state, new_state, created_at FROM admin_audit_logs ORDER BY created_at DESC, id DESC LIMIT 50 OFFSET $1', [(page - 1) * 50]);
      result = { logs: rows.rows, page };
    } else if (/^\/api\/admin\/guestbook\/messages\/[^/]+\/status$/.test(pathname) && request.method === 'PATCH') {
      const id = pathname.split('/')[5];
      result = await moderate(pool, username, id, body?.status);
    } else if (/^\/api\/admin\/guestbook\/messages\/[^/]+$/.test(pathname) && request.method === 'DELETE') {
      result = await moderate(pool, username, pathname.split('/')[5], 'deleted');
    } else if (/^\/api\/admin\/guestbook\/messages\/[^/]+\/restore$/.test(pathname) && request.method === 'POST') {
      result = await moderate(pool, username, pathname.split('/')[5], 'pending');
    } else if (pathname === '/api/admin/guestbook/bulk-moderation' && request.method === 'POST') {
      if (!Array.isArray(body?.ids) || body.ids.length < 1 || body.ids.length > 100 || body.ids.some((id) => !UUID.test(id)) || !['published', 'hidden'].includes(body.status)) throw Object.assign(new Error('Invalid batch.'), { statusCode: 400 });
      const unique = [...new Set(body.ids)];
      result = await withTransaction(pool, async (client) => {
        await lockEventDataMutation(client);
        const old = await client.query('SELECT id, status FROM guestbook_messages WHERE id = ANY($1::uuid[]) FOR UPDATE', [unique]);
        if (old.rows.length !== unique.length || old.rows.some((row) => row.status === 'deleted')) return { statusCode: 409, error: 'Pilihan ucapan tidak valid.' };
        await client.query(`UPDATE guestbook_messages SET status = $2, updated_at = now(), moderated_at = now(), moderated_by = $3,
          published_at = CASE WHEN $2::varchar = 'published' THEN now() ELSE published_at END WHERE id = ANY($1::uuid[])`, [unique, body.status, username]);
        for (const row of old.rows) await audit(client, username, 'bulk_moderate', 'guestbook_message', row.id, { status: row.status }, { status: body.status });
        return { updated: unique.length };
      });
    } else if (pathname === '/api/admin/guests/import-preview' && request.method === 'POST') {
      const excelBase64 = body?.excelBase64 ?? body?.xlsxBase64;
      const extension = body?.fileExtension || '.xlsx';
      if (typeof excelBase64 !== 'string' || excelBase64.length > 1_400_000 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(excelBase64)) throw Object.assign(new Error('File Excel tidak valid.'), { statusCode: 400 });
      let csvText;
      try { csvText = parseExcelGuestCsv(Buffer.from(excelBase64, 'base64'), extension); }
      catch (error) { throw Object.assign(new Error(error.message || 'File Excel tidak valid atau formatnya tidak didukung.'), { statusCode: 400 }); }
      if (body?.smartDistribution === true) {
        result = { csvText };
      } else {
        const reserved = await pool.query('SELECT DISTINCT guest_id FROM guests');
        let guests;
        try { guests = previewImport(csvText, reserved.rows.map((row) => ({ guestId: row.guest_id }))); }
        catch (error) { throw Object.assign(new Error(error.message || 'Periksa kolom nama dan nomor WhatsApp pada Excel.'), { statusCode: 400 }); }
        result = { csvText, guests };
      }
    } else if (pathname === '/api/admin/distribution/import-report' && request.method === 'POST') {
      if (!Array.isArray(body?.created) || !Array.isArray(body?.updated) || !Array.isArray(body?.unchanged) || body.created.length + body.updated.length + body.unchanged.length > 300) throw Object.assign(new Error('Laporan impor tidak valid.'), { statusCode: 400 });
      const format = body.format === 'xlsx' ? 'xlsx' : 'csv';
      const rows = [['Kategori', 'Nama Perusahaan', 'Guest ID', 'PIC Lama', 'PIC Baru', 'No Telp Lama', 'No Telp Baru'], ...[
        ...body.created.map((row) => ['Baru', row.name, row.guestId || '', '', row.pic || '', '', row.phoneNumber || '']),
        ...body.updated.map((row) => ['Diperbarui', row.name, row.guestId || '', row.oldPic || '', row.pic || '', row.oldPhone || '', row.phoneNumber || '']),
        ...body.unchanged.map((row) => ['Identik', row.name, row.guestId || '', row.pic || '', row.pic || '', row.phoneNumber || '', row.phoneNumber || ''])
      ]];
      response.writeHead(200, { 'Content-Type': format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="laporan-impor.${format}"`, 'Cache-Control': 'no-store' });
      response.end(format === 'xlsx' ? buildXlsx(rows) : csv(rows.slice(1).map((row) => Object.fromEntries(rows[0].map((header, index) => [header, row[index]]))), rows[0]));
      return true;
    } else if (pathname === '/api/admin/guests/import-preview-smart' && request.method === 'POST' && typeof body?.csv === 'string') {
      try { result = await buildSmartImportPreview(pool, body.csv); }
      catch (error) { throw Object.assign(error, { statusCode: 400 }); }
    } else if (pathname === '/api/admin/guests/import' && request.method === 'POST') {
      if (typeof body?.csv !== 'string' || body.csv.length > (body?.smartDistribution === true ? 1_400_000 : 100_000)) throw Object.assign(new Error('Invalid CSV.'), { statusCode: 400 });
      let rows, legacy, preview;
      try {
        rows = parseCsv(body.csv);
        legacy = rows[0]?.length === 3 && rows[0][0].trim() === 'guestId' && rows[0][1].trim() === 'guestName' && rows[0][2].trim() === 'invitationUrl';
        preview = body?.smartDistribution === true ? [] : legacy
          ? validateGuestBatch(rows.slice(1).map((row) => ({ guestId: row[0], guestName: row[1] })))
          : previewImport(body.csv);
      } catch { throw Object.assign(new Error('Invalid CSV.'), { statusCode: 400 }); }
      result = await withTransaction(pool, async (client) => {
        await lockEventDataMutation(client);
        await client.query('SELECT pg_advisory_xact_lock(44150)');
        const validAfter = await readInvitationTokenEpoch(client);
        const current = await client.query("SELECT guest_id FROM guests WHERE invitation_status <> 'void'");
        const reserved = await client.query('SELECT DISTINCT guest_id FROM guests');
        if (body?.smartDistribution === true) return { imported: 0, warning: null };
        if (current.rows.length + preview.length > 150) throw Object.assign(new Error('Capacity reached.'), { statusCode: 409 });
        const existingIds = new Set(reserved.rows.map((row) => row.guest_id));
        if (!legacy && !(rows[0]?.length === 2 && rows[0][0].trim() === 'guestId' && rows[0][1].trim() === 'guestName')) {
          try { preview = previewImport(body.csv, reserved.rows.map((row) => ({ guestId: row.guest_id }))); }
          catch { throw Object.assign(new Error('Invalid CSV.'), { statusCode: 400 }); }
        }
        if (!legacy && preview.some((guest) => existingIds.has(guest.guestId))) throw Object.assign(new Error('Guest ID already exists.'), { statusCode: 409 });
        for (const [index, guest] of preview.entries()) {
          let digest = null;
          if (legacy) {
            const urlValue = rows[index + 1][2];
            let token;
            try {
              const link = new URL(urlValue);
              if (link.protocol !== 'https:' || !/^#\/undangan\/[A-Za-z\d._-]{1,4096}$/.test(link.hash)) throw new Error('bad URL');
              token = link.hash.slice('#/undangan/'.length);
            } catch { throw Object.assign(new Error('Invalid legacy URL.'), { statusCode: 400 }); }
            const claim = validateInvitationClaims(token, secret);
            if (!claim.valid || claim.issuedAt < validAfter || claim.guest.id !== guest.guestId || claim.guest.name !== guest.guestName) throw Object.assign(new Error('Legacy token mismatch.'), { statusCode: 400 });
            digest = tokenDigest(token);
          }
          await client.query('INSERT INTO guests (guest_id, guest_name, phone_number, distribution_pic, invitation_status, token_digest) VALUES ($1, $2, $3, $4, $5, $6)', [guest.guestId, guest.guestName, guest.phoneNumber || null, guest.distributionPic || null, 'created', digest]);
        }
        await audit(client, username, 'guest_import', 'guests', null, null, { count: preview.length });
        return { imported: preview.length, warning: legacy ? null : 'Token lama perlu dipetakan secara eksplisit sebelum tamu dapat RSVP.' };
      });
    } else if (pathname === '/api/admin/export' && request.method === 'GET') {
      const type = url.searchParams.get('type') || 'guests';
      const filters = { guests: ['guest_id', 'guest_name', 'phone_number', 'invitation_status', 'invitation_url', 'generated_at', 'expires_at', 'url_status'], rsvp: ['guest_id', 'invitation_guest_name', 'submitter_name', 'invitation_source', 'guest_count', 'attendance_status', 'updated_at'], messages: ['guest_id', 'guest_name', 'message', 'status', 'created_at'] };
      if (!filters[type]) throw Object.assign(new Error('Invalid export.'), { statusCode: 400 });
      const status = url.searchParams.get('status') || 'all';
      if (type === 'rsvp' && !['all', 'attending', 'not_attending', 'unconfirmed'].includes(status)) throw Object.assign(new Error('Invalid export.'), { statusCode: 400 });
      if (type === 'messages' && status !== 'all' && !STATUSES.has(status)) throw Object.assign(new Error('Invalid export.'), { statusCode: 400 });
      const queries = {
        guests: `SELECT g.guest_id, g.guest_name, g.phone_number, g.invitation_status,
          CASE WHEN s.code IS NULL THEN '' ELSE $1 || '/u/' || s.code END AS invitation_url,
          s.created_at AS generated_at, s.expires_at,
          CASE WHEN s.code IS NULL THEN 'missing' WHEN s.expires_at > now() THEN 'active' ELSE 'expired' END AS url_status
          FROM guests g LEFT JOIN invitation_short_links s ON s.guest_ref = g.id AND s.is_primary
          WHERE g.invitation_status <> 'void' ORDER BY g.created_at`,
        rsvp: `SELECT g.guest_id, g.guest_name AS invitation_guest_name, COALESCE(r.submitter_name, g.guest_name) AS submitter_name,
          r.invitation_source, r.guest_count, r.attendance_status, r.updated_at FROM rsvp_responses r
          LEFT JOIN guests g ON r.guest_ref = g.id WHERE ($1 = 'all' OR r.attendance_status = $1) ORDER BY r.updated_at`,
        messages: `SELECT g.guest_id, m.guest_name, m.invitation_source, m.message, m.status, m.created_at FROM guestbook_messages m
          LEFT JOIN guests g ON g.id = m.guest_ref WHERE ($1 = 'all' OR m.status = $1) ORDER BY m.created_at`
      };
      if (type === 'rsvp' && status === 'unconfirmed') {
        queries.rsvp = `SELECT g.guest_id, g.guest_name AS invitation_guest_name, g.guest_name AS submitter_name,
          'unconfirmed' AS invitation_source, 0 AS guest_count, 'unconfirmed' AS attendance_status, NULL::timestamptz AS updated_at
          FROM guests g LEFT JOIN rsvp_responses r ON r.guest_ref = g.id WHERE r.id IS NULL AND g.invitation_status <> 'void'
          ORDER BY g.created_at`;
      }
      const rows = await pool.query(queries[type], type === 'guests' ? [publicBaseUrl] : type === 'rsvp' && status === 'unconfirmed' ? [] : [status]);
      try { await pool.query('INSERT INTO admin_audit_logs (admin_identifier, action, target_type, target_id, previous_state, new_state) VALUES ($1, $2, $3, NULL, NULL, $4::jsonb)', [username, 'export_data', type, JSON.stringify({ status, count: rows.rowCount })]); } catch { /* export remains available if audit storage is temporarily unavailable */ }
      response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="infinity8-${type}.csv"`, 'Cache-Control': 'no-store' });
      response.end(csv(rows.rows, filters[type]));
      return true;
    } else {
      sendJson(response, 404, { error: 'Endpoint tidak ditemukan.' });
      return true;
    }
    const payload = pathname.startsWith('/api/admin/whatsapp-captions') && result && !result.statusCode
      ? stringifyUnicodeSafeJson(result)
      : result;
    sendJson(response, result?.statusCode || 200, payload);
  } catch (error) {
    const conflict = error.statusCode === 409 || error.code === '23505';
    const expiryConflict = error.statusCode === 409
      && (pathname.startsWith('/api/admin/invitation-expiry') || pathname.startsWith('/api/admin/short-links'));
    const statusCode = [400, 403, 404, 429].includes(error.statusCode) ? error.statusCode : conflict ? 409 : 503;
    const message = (pathname === '/api/admin/guests/import-preview' || pathname === '/api/admin/distribution/import-preview' || pathname === '/api/admin/guests/import-preview-smart') && error.statusCode === 400 ? error.message
      : error.statusCode === 400 ? 'Permintaan tidak valid.'
      : error.statusCode === 403 ? 'Password administrator tidak valid.'
      : error.statusCode === 404 ? error.message
        : error.statusCode === 429 ? 'Reset terlalu sering dicoba. Coba lagi setelah 15 menit.'
          : expiryConflict || pathname.startsWith('/api/admin/distribution/pics') || (pathname === '/api/admin/guests/import' && body?.smart === true) ? error.message
          : conflict ? 'Batas 150 undangan tercapai atau token sudah terdaftar.' : 'Database sementara tidak tersedia.';
    sendJson(response, statusCode, { error: message, ...(error.inactivePic ? { inactivePic: error.inactivePic } : {}) });
  }
  return true;
}

module.exports = { handleAdminApi, moderate, safeCsvCell };
