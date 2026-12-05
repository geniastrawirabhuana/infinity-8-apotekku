'use strict';

const { withTransaction } = require('./event-db');
const { previewImport, parseCsv, validateGuestBatch } = require('./invitation-manager-core');
const { validateInvitationClaims } = require('./invitations');
const { tokenDigest } = require('./event-public-api');
const { validateWebsiteContent } = require('./website-content');
const { lockEventDataMutation, readInvitationTokenEpoch } = require('./event-data-reset');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = new Set(['pending', 'published', 'hidden', 'rejected', 'deleted']);
const SETTINGS = new Set(['guestbook_enabled', 'publication_mode', 'max_message_length', 'messages_per_guest']);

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

function csv(rows, columns) {
  return '\uFEFF' + [columns.join(','), ...rows.map((row) => columns.map((column) => safeCsvCell(row[column])).join(','))].join('\r\n') + '\r\n';
}

async function audit(client, admin, action, targetType, targetId, previous, next) {
  await client.query(`INSERT INTO admin_audit_logs (admin_identifier, action, target_type, target_id, previous_state, new_state)
    VALUES ($1, $2, $3, $4, $5, $6)`, [admin, action, targetType, targetId, previous || null, next || null]);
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

async function handleAdminApi({ request, response, pathname, pool, session, auth, username, secret, publicBaseUrl = '', sendJson, readJsonBody, sameOriginMutation, resetRateLimiter, resetAddressRateLimiter, getClientAddress = () => '' }) {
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
    try { body = await readJsonBody(request, 128 * 1024); }
    catch { sendJson(response, 400, { error: 'Permintaan tidak valid atau terlalu besar.' }); return true; }
  }
  try {
    let result;
    if (pathname === '/api/admin/reset-data/summary' && request.method === 'GET') {
      const counts = await pool.query(`SELECT
        (SELECT count(*)::int FROM guests) AS guests,
        (SELECT count(*)::int FROM invitation_short_links) AS invitation_short_links,
        (SELECT count(*)::int FROM guest_token_claims) AS guest_token_claims,
        (SELECT count(*)::int FROM rsvp_responses) AS rsvp_responses,
        (SELECT count(*)::int FROM rsvp_responses WHERE guest_ref IS NOT NULL) AS personal_rsvp,
        (SELECT count(*)::int FROM rsvp_responses WHERE guest_ref IS NULL) AS general_rsvp,
        (SELECT count(*)::int FROM rsvp_idempotency) AS rsvp_idempotency,
        (SELECT count(*)::int FROM direct_rsvp_idempotency) AS direct_rsvp_idempotency,
        (SELECT count(*)::int FROM guestbook_messages) AS guestbook_messages,
        (SELECT count(*)::int FROM guestbook_messages WHERE guest_ref IS NOT NULL) AS personal_guestbook_messages,
        (SELECT count(*)::int FROM guestbook_messages WHERE guest_ref IS NULL) AS general_guestbook_messages,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'pending') AS guestbook_pending,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'published') AS guestbook_published,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'hidden') AS guestbook_hidden,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'rejected') AS guestbook_rejected,
        (SELECT count(*)::int FROM guestbook_messages WHERE status = 'deleted') AS guestbook_deleted`);
      result = counts.rows[0];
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
        (SELECT count(*)::int FROM invitation_short_links s JOIN guests g ON g.id = s.guest_ref WHERE g.invitation_status <> 'void' AND s.expires_at > now()) AS generated_urls,
        (SELECT count(*)::int FROM rsvp_responses WHERE attendance_status = 'attending') AS attending,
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
    } else if (pathname === '/api/admin/guests' && request.method === 'GET') {
      const page = integerParam(url.searchParams.get('page'), 1, 100000);
      const limit = integerParam(url.searchParams.get('limit'), 25, 100);
      const search = String(url.searchParams.get('search') || '').slice(0, 80);
      const rows = await pool.query(`SELECT g.id, g.guest_id, g.guest_name, g.invitation_status, g.created_at,
        r.attendance_status, r.updated_at AS rsvp_updated_at FROM guests g LEFT JOIN LATERAL
        (SELECT attendance_status, updated_at FROM rsvp_responses WHERE guest_ref = g.id ORDER BY updated_at DESC, id DESC LIMIT 1) r ON true
        WHERE ($1 = '' OR g.guest_name ILIKE '%' || $1 || '%' OR g.guest_id ILIKE '%' || $1 || '%')
        ORDER BY g.created_at DESC, g.id DESC LIMIT $2 OFFSET $3`, [search, limit, (page - 1) * limit]);
      result = { guests: rows.rows, page, limit };
    } else if (pathname === '/api/admin/rsvp' && request.method === 'GET') {
      const page = integerParam(url.searchParams.get('page'), 1, 100000);
      const status = url.searchParams.get('status') || 'all';
      if (!['all', 'attending', 'not_attending', 'unconfirmed'].includes(status)) throw Object.assign(new Error('Invalid status.'), { statusCode: 400 });
      const search = String(url.searchParams.get('search') || '').slice(0, 80);
      const sort = url.searchParams.get('sort') === 'oldest' ? 'ASC' : 'DESC';
      const rows = status === 'unconfirmed'
        ? await pool.query(`SELECT NULL::uuid AS id, g.guest_id, g.guest_name, g.guest_name AS invitation_guest_name,
            g.invitation_status, NULL::varchar AS attendance_status, NULL::timestamptz AS updated_at,
            NULL::varchar AS invitation_source, NULL::smallint AS guest_count, 0::int AS message_count
            FROM guests g LEFT JOIN rsvp_responses r ON r.guest_ref = g.id WHERE r.id IS NULL AND g.invitation_status <> 'void'
              AND ($1 = '' OR g.guest_name ILIKE '%' || $1 || '%' OR g.guest_id ILIKE '%' || $1 || '%')
            ORDER BY g.created_at ${sort}, g.id ${sort} LIMIT 25 OFFSET $2`, [search, (page - 1) * 25])
        : await pool.query(`SELECT r.id, g.guest_id, COALESCE(r.submitter_name, g.guest_name) AS guest_name,
            g.guest_name AS invitation_guest_name, g.invitation_status, r.attendance_status, r.updated_at,
            r.invitation_source, r.guest_count,
            (SELECT count(*)::int FROM guestbook_messages m WHERE
              (r.submission_id IS NOT NULL AND m.submission_id = r.submission_id)
              OR (r.submission_id IS NULL AND m.submission_id IS NULL AND m.guest_ref = r.guest_ref)) AS message_count
            FROM rsvp_responses r LEFT JOIN guests g ON r.guest_ref = g.id
            WHERE ($1 = 'all' OR r.attendance_status = $1)
              AND ($2 = '' OR COALESCE(r.submitter_name, g.guest_name) ILIKE '%' || $2 || '%' OR g.guest_id ILIKE '%' || $2 || '%')
            ORDER BY r.updated_at ${sort}, r.id ${sort} LIMIT 25 OFFSET $3`, [status, search, (page - 1) * 25]);
      result = { responses: rows.rows, page };
    } else if (pathname === '/api/admin/guestbook/messages' && request.method === 'GET') {
      const page = integerParam(url.searchParams.get('page'), 1, 100000);
      const status = url.searchParams.get('status') || 'all';
      if (status !== 'all' && !STATUSES.has(status)) throw Object.assign(new Error('Invalid status.'), { statusCode: 400 });
      const search = String(url.searchParams.get('search') || '').slice(0, 80);
      const from = url.searchParams.get('from') || null;
      const to = url.searchParams.get('to') || null;
      if ([from, to].some((value) => value && !/^\d{4}-\d{2}-\d{2}$/.test(value))) throw Object.assign(new Error('Invalid date.'), { statusCode: 400 });
      const sort = url.searchParams.get('sort') === 'oldest' ? 'ASC' : 'DESC';
      const rows = await pool.query(`SELECT m.id, m.guest_name, g.guest_id, m.invitation_source, m.message, m.status, m.created_at,
        m.published_at, m.moderated_at, m.moderated_by FROM guestbook_messages m LEFT JOIN guests g ON g.id = m.guest_ref
        WHERE ($1 = 'all' OR m.status = $1) AND ($2 = '' OR m.guest_name ILIKE '%' || $2 || '%' OR m.message ILIKE '%' || $2 || '%')
          AND ($4::date IS NULL OR m.created_at >= $4::date) AND ($5::date IS NULL OR m.created_at < $5::date + interval '1 day')
        ORDER BY m.created_at ${sort}, m.id ${sort} LIMIT 25 OFFSET $3`, [status, search, (page - 1) * 25, from, to]);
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
      }
      result = await withTransaction(pool, async (client) => {
        const previous = await client.query('SELECT setting_key, setting_value FROM event_settings WHERE setting_key = ANY($1) FOR UPDATE', [entries.map(([key]) => key)]);
        for (const [key, value] of entries) await client.query('UPDATE event_settings SET setting_value = $2, updated_at = now(), updated_by = $3 WHERE setting_key = $1', [key, value, username]);
        await audit(client, username, 'settings_update', 'event_settings', null, Object.fromEntries(previous.rows.map((row) => [row.setting_key, row.setting_value])), body);
        return { saved: true };
      });
    } else if (pathname === '/api/admin/website-content' && request.method === 'GET') {
      const rows = await pool.query('SELECT draft, published, updated_at, published_at FROM website_content_state WHERE singleton = true');
      result = rows.rows[0] || { draft: {}, published: null };
    } else if (pathname === '/api/admin/website-content' && request.method === 'PUT') {
      result = await withTransaction(pool, async (client) => {
        const previous = await client.query('SELECT draft FROM website_content_state WHERE singleton = true FOR UPDATE');
        const draft = validateWebsiteContent(mergeWebsiteContent(previous.rows[0]?.draft || {}, body?.content));
        await client.query('UPDATE website_content_state SET draft = $1::jsonb, updated_at = now(), updated_by = $2 WHERE singleton = true', [JSON.stringify(draft), username]);
        await audit(client, username, 'website_content_draft_save', 'website_content', null, previous.rows[0]?.draft, { saved: true });
        return { saved: true };
      });
    } else if (pathname === '/api/admin/website-content/preview' && request.method === 'POST') {
      result = { preview: validateWebsiteContent(body?.content) };
    } else if (pathname === '/api/admin/website-content/publish' && request.method === 'POST') {
      result = await withTransaction(pool, async (client) => {
        const current = await client.query('SELECT draft, published FROM website_content_state WHERE singleton = true FOR UPDATE');
        if (!current.rows.length) throw Object.assign(new Error('Konten website belum diinisialisasi.'), { statusCode: 409 });
        const content = validateWebsiteContent(mergeWebsiteContent(current.rows[0].published || {}, current.rows[0].draft));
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
    } else if (pathname === '/api/admin/guests/import' && request.method === 'POST') {
      if (typeof body?.csv !== 'string' || body.csv.length > 100_000) throw Object.assign(new Error('Invalid CSV.'), { statusCode: 400 });
      let rows, legacy, preview;
      try {
        rows = parseCsv(body.csv);
        legacy = rows[0]?.length === 3 && rows[0][0].trim() === 'guestId' && rows[0][1].trim() === 'guestName' && rows[0][2].trim() === 'invitationUrl';
        preview = legacy
          ? validateGuestBatch(rows.slice(1).map((row) => ({ guestId: row[0], guestName: row[1] })))
          : previewImport(body.csv);
      } catch { throw Object.assign(new Error('Invalid CSV.'), { statusCode: 400 }); }
      result = await withTransaction(pool, async (client) => {
        await lockEventDataMutation(client);
        await client.query('SELECT pg_advisory_xact_lock(44150)');
        const validAfter = await readInvitationTokenEpoch(client);
        const current = await client.query("SELECT guest_id FROM guests WHERE invitation_status <> 'void'");
        if (current.rows.length + preview.length > 150) throw Object.assign(new Error('Capacity reached.'), { statusCode: 409 });
        const existingIds = new Set(current.rows.map((row) => row.guest_id));
        if (!legacy && rows[0]?.length === 1) {
          try { preview = previewImport(body.csv, current.rows.map((row) => ({ guestId: row.guest_id }))); }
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
          await client.query('INSERT INTO guests (guest_id, guest_name, invitation_status, token_digest) VALUES ($1, $2, $3, $4)', [guest.guestId, guest.guestName, 'created', digest]);
        }
        await audit(client, username, 'guest_import', 'guests', null, null, { count: preview.length });
        return { imported: preview.length, warning: legacy ? null : 'Token lama perlu dipetakan secara eksplisit sebelum tamu dapat RSVP.' };
      });
    } else if (pathname === '/api/admin/export' && request.method === 'GET') {
      const type = url.searchParams.get('type') || 'guests';
      const filters = { guests: ['guest_id', 'guest_name', 'invitation_status', 'invitation_url', 'generated_at', 'expires_at'], rsvp: ['guest_id', 'invitation_guest_name', 'submitter_name', 'invitation_source', 'guest_count', 'attendance_status', 'updated_at'], messages: ['guest_id', 'guest_name', 'message', 'status', 'created_at'] };
      if (!filters[type]) throw Object.assign(new Error('Invalid export.'), { statusCode: 400 });
      const status = url.searchParams.get('status') || 'all';
      if (type === 'rsvp' && !['all', 'attending', 'not_attending', 'unconfirmed'].includes(status)) throw Object.assign(new Error('Invalid export.'), { statusCode: 400 });
      if (type === 'messages' && status !== 'all' && !STATUSES.has(status)) throw Object.assign(new Error('Invalid export.'), { statusCode: 400 });
      const queries = {
        guests: `SELECT g.guest_id, g.guest_name, g.invitation_status,
          CASE WHEN s.code IS NULL THEN '' ELSE $1 || '/u/' || s.code END AS invitation_url,
          NULL::timestamptz AS generated_at, NULL::timestamptz AS expires_at
          FROM guests g LEFT JOIN LATERAL (SELECT code FROM invitation_short_links WHERE guest_ref = g.id AND expires_at > now()
            ORDER BY created_at DESC LIMIT 1) s ON true ORDER BY g.created_at`,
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
    sendJson(response, result?.statusCode || 200, result);
  } catch (error) {
    const conflict = error.statusCode === 409 || error.code === '23505';
    const statusCode = [400, 403, 429].includes(error.statusCode) ? error.statusCode : conflict ? 409 : 503;
    const message = error.statusCode === 400 ? 'Permintaan tidak valid.'
      : error.statusCode === 403 ? 'Password administrator tidak valid.'
        : error.statusCode === 429 ? 'Reset terlalu sering dicoba. Coba lagi setelah 15 menit.'
          : conflict ? 'Batas 150 undangan tercapai atau token sudah terdaftar.' : 'Database sementara tidak tersedia.';
    sendJson(response, statusCode, { error: message });
  }
  return true;
}

module.exports = { handleAdminApi, moderate, safeCsvCell };
