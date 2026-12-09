'use strict';

const { createHash } = require('node:crypto');
const { validateInvitationClaims } = require('./invitations');
const { withTransaction } = require('./event-db');
const { lockEventDataMutation, readInvitationTokenEpoch } = require('./event-data-reset');

const DEFAULT_CONFIG = Object.freeze({ guestbookEnabled: true, maxMessageLength: 500, maxAttendanceCount: 25, publicPageSize: 5 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const settingKeys = ['guestbook_enabled', 'publication_mode', 'max_message_length', 'messages_per_guest', 'public_page_size', 'max_attendance_count'];

function tokenDigest(token) { return createHash('sha256').update(token).digest(); }

async function readSettings(client) {
  const result = await client.query('SELECT setting_key, setting_value FROM event_settings WHERE setting_key = ANY($1)', [settingKeys]);
  const values = Object.fromEntries(result.rows.map(({ setting_key, setting_value }) => [setting_key, setting_value]));
  return {
    guestbookEnabled: values.guestbook_enabled === 'true',
    publicationMode: values.publication_mode === 'auto' ? 'auto' : 'manual',
    maxMessageLength: Math.min(500, Math.max(1, Number(values.max_message_length) || 500)),
    messagesPerGuest: Math.min(50, Math.max(1, Number(values.messages_per_guest) || 3)),
    maxAttendanceCount: Math.min(100, Math.max(1, Number(values.max_attendance_count) || 25)),
    publicPageSize: 5
  };
}

function parseCursor(raw) {
  if (!raw) return null;
  if (typeof raw !== 'string' || raw.length > 160 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw Object.assign(new Error('Invalid cursor.'), { statusCode: 400 });
  let data;
  try { data = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch { throw Object.assign(new Error('Invalid cursor.'), { statusCode: 400 }); }
  if (!Array.isArray(data) || data.length !== 2 || !/^\d{4}-\d\d-\d\dT/.test(data[0]) || !/^[0-9a-f-]{36}$/.test(data[1])) throw Object.assign(new Error('Invalid cursor.'), { statusCode: 400 });
  return data;
}

async function publicMessages(pool, cursorText) {
  const cursor = parseCursor(cursorText);
  const result = await pool.query(`SELECT id, guest_name, message, created_at,
    to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
    FROM public_guestbook_messages
    WHERE ($1::timestamptz IS NULL OR (created_at, id) < ($1::timestamptz, $2::uuid))
    ORDER BY created_at DESC, id DESC LIMIT 6`, [cursor?.[0] || null, cursor?.[1] || null]);
  const page = result.rows.slice(0, 5);
  const total = await pool.query('SELECT count(*)::integer AS total FROM public_guestbook_messages');
  const last = page.at(-1);
  return {
    messages: page.map((row) => ({ id: row.id, name: row.guest_name, message: row.message, createdAt: row.created_at })),
    total: total.rows[0].total,
    nextCursor: result.rows.length > 5 && last ? Buffer.from(JSON.stringify([last.cursor_at, last.id])).toString('base64url') : null
  };
}

function validateSubmission(body, settings) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'Permintaan tidak valid.';
  if (!['attending', 'not_attending'].includes(body.attendance)) return 'Pilih status kehadiran.';
  if (!Number.isInteger(body.guestCount) || body.guestCount < 0 || body.guestCount > 2147483647) return 'Jumlah kehadiran harus berupa bilangan bulat positif.';
  if (body.attendance === 'attending' && body.guestCount < 1) return 'Jumlah kehadiran minimal 1 untuk tamu yang hadir.';
  if (body.attendance === 'attending' && body.guestCount > (settings.maxAttendanceCount || 25)) return `Jumlah kehadiran maksimal ${settings.maxAttendanceCount || 25}.`;
  if (body.attendance === 'not_attending' && body.guestCount !== 0) return 'Jumlah kehadiran harus 0 jika tidak hadir.';
  if (typeof body.idempotencyKey !== 'string' || !UUID.test(body.idempotencyKey)) return 'Permintaan tidak valid.';
  if (typeof body.name !== 'string' || !body.name.trim() || Array.from(body.name.trim()).length > 80 || /[\u0000-\u001f\u007f-\u009f]/u.test(body.name)) return 'Nama tamu/perusahaan wajib diisi dan maksimal 80 karakter.';
  if (body.submissionId !== undefined && (typeof body.submissionId !== 'string' || !UUID.test(body.submissionId))) return 'Permintaan tidak valid.';
  if (!body.token && !body.submissionId) return 'Permintaan tidak valid.';
  if (typeof body.message !== 'string') return 'Ucapan tidak valid.';
  const message = body.message.trim().normalize('NFC');
  if (Array.from(message).length > settings.maxMessageLength || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(message)) return 'Ucapan terlalu panjang atau mengandung karakter tidak valid.';
  if (message && !settings.guestbookEnabled) return 'Pengiriman ucapan sedang dinonaktifkan. Hapus ucapan untuk mengirim RSVP.';
  return null;
}

function submissionWithVerifiedName(body, guest) {
  if (guest?.is_name_slug) return { ...body, name: guest.guest_name };
  if (guest && (body.name === undefined || body.name === '')) return { ...body, name: guest.guest_name };
  return body;
}

async function guestForToken(client, token, secret, now) {
  const claims = validateInvitationClaims(token, secret, now);
  if (!claims.valid) return null;
  const validAfter = await readInvitationTokenEpoch(client);
  if (claims.issuedAt < validAfter) return null;
  const result = await client.query(`SELECT g.id, g.guest_id, g.guest_name FROM guests g
    WHERE g.invitation_status <> 'void' AND
      ((g.token_digest = $1 AND g.guest_id = $2 AND g.guest_name = $3)
       OR EXISTS (SELECT 1 FROM guest_token_claims t WHERE t.token_digest = $1 AND t.guest_ref = g.id
         AND t.guest_id = $2 AND t.guest_name = $3))`, [tokenDigest(token), claims.guest.id, claims.guest.name]);
  return result.rows[0] || null;
}

async function guestForShortCode(client, code, now = Date.now()) {
  if (typeof code !== 'string' || code.length > 160 || !/^(?:[a-z0-9]+(?:-[a-z0-9]+)*|(?:[a-z0-9-]{1,48}-)?[A-Za-z0-9_-]{16})$/u.test(code)) return null;
  const result = await client.query(`SELECT g.id, g.guest_id, g.guest_name, s.is_name_slug FROM invitation_short_links s
    JOIN guests g ON g.id = s.guest_ref WHERE s.code = $1 AND s.expires_at > to_timestamp($2 / 1000.0)
      AND g.invitation_status <> 'void'`, [code, now]);
  return result.rows[0] || null;
}

async function resolveShortCode(client, code, now) {
  if (typeof code !== 'string' || code.length > 160 || !/^(?:[a-z0-9]+(?:-[a-z0-9]+)*|(?:[a-z0-9-]{1,48}-)?[A-Za-z0-9_-]{16})$/u.test(code)) return { valid: false, guest: null };
  const result = await client.query(`SELECT g.guest_name, s.expires_at, s.is_name_slug FROM invitation_short_links s
    JOIN guests g ON g.id = s.guest_ref WHERE s.code = $1 AND g.invitation_status <> 'void'`, [code]);
  const row = result.rows[0];
  if (!row) return { valid: false, guest: null };
  if (row.is_name_slug) return { valid: false, guest: null };
  if (new Date(row.expires_at).getTime() <= now) return { valid: false, guest: null, expired: true };
  return { valid: true, guest: { name: row.guest_name } };
}

async function resolveInvitation(pool, { token, code }, secret, now = Date.now()) {
  if (token) {
    const claims = validateInvitationClaims(token, secret, now);
    if (!claims.valid) return claims.expired ? { valid: false, guest: null, expired: true } : { valid: false, guest: null };
    if (pool && claims.issuedAt < await readInvitationTokenEpoch(pool)) return { valid: false, guest: null };
    return { valid: true, guest: { name: claims.guest.name } };
  }
  if (!pool || !code) return { valid: false, guest: null };
  return resolveShortCode(pool, code, now);
}

async function myRsvp(pool, token, secret, now = Date.now(), submissionId = null) {
  const guest = await guestForToken(pool, token, secret, now);
  if (!guest) return { error: 'Undangan belum terdaftar untuk RSVP.', statusCode: 403 };
  const result = submissionId
    ? await pool.query('SELECT attendance_status, guest_count, updated_at FROM rsvp_responses WHERE guest_ref = $1 AND submission_id = $2', [guest.id, submissionId])
    : await pool.query('SELECT attendance_status, guest_count, updated_at FROM rsvp_responses WHERE guest_ref = $1 ORDER BY updated_at DESC, id DESC LIMIT 1', [guest.id]);
  return { attendance: result.rows[0]?.attendance_status || null, guestCount: result.rows[0]?.guest_count ?? null, updatedAt: result.rows[0]?.updated_at || null };
}

async function myRsvpByShortCode(pool, code, now = Date.now(), submissionId = null) {
  const link = await pool.query('SELECT is_name_slug FROM invitation_short_links WHERE code = $1', [code]);
  if (link.rows[0]?.is_name_slug) return { error: 'Status RSVP personal tidak tersedia melalui URL nama.', statusCode: 403 };
  const guest = await guestForShortCode(pool, code, now);
  if (!guest) return { error: 'Undangan tidak ditemukan atau sudah tidak aktif.', statusCode: 403 };
  const result = submissionId
    ? await pool.query('SELECT attendance_status, guest_count, updated_at FROM rsvp_responses WHERE guest_ref = $1 AND submission_id = $2', [guest.id, submissionId])
    : await pool.query('SELECT attendance_status, guest_count, updated_at FROM rsvp_responses WHERE guest_ref = $1 ORDER BY updated_at DESC, id DESC LIMIT 1', [guest.id]);
  return { attendance: result.rows[0]?.attendance_status || null, guestCount: result.rows[0]?.guest_count ?? null, updatedAt: result.rows[0]?.updated_at || null };
}

async function rsvpAvailability(pool, { token, code }, secret, now = Date.now()) {
  const guest = token ? await guestForToken(pool, token, secret, now)
    : code ? await guestForShortCode(pool, code, now) : null;
  if (!guest) return { statusCode: 403, error: 'Undangan tidak ditemukan atau sudah tidak aktif.' };
  const result = await pool.query('SELECT EXISTS (SELECT 1 FROM rsvp_responses WHERE guest_ref = $1) AS submitted', [guest.id]);
  return { available: !result.rows[0].submitted };
}

async function submitRsvp(pool, body, secret, now = Date.now()) {
  if (body?.token !== undefined && (typeof body.token !== 'string' || !body.token || body.token.length > 4096)) return { statusCode: 403, error: 'Undangan tidak valid.' };
  if (body?.invitationCode !== undefined && (typeof body.invitationCode !== 'string' || body.invitationCode.length > 160)) return { statusCode: 403, error: 'Undangan tidak valid.' };
  return withTransaction(pool, async (client) => {
    await lockEventDataMutation(client);
    const guest = body.token ? await guestForToken(client, body.token, secret, now)
      : body.invitationCode ? await guestForShortCode(client, body.invitationCode, now) : null;
    if ((body.token || body.invitationCode) && !guest) return { statusCode: 403, error: 'Undangan belum terdaftar untuk RSVP.' };
    const submissionId = body.submissionId || null;
    const identity = guest ? `guest:${guest.id}` : `submission:${submissionId}`;
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [identity]);
    const settings = await readSettings(client);
    // Legacy personal clients may omit the editable name; preserve their
    // existing invitation identity while direct submissions must provide one.
    const effectiveBody = submissionWithVerifiedName(body, guest);
    const problem = validateSubmission(effectiveBody, settings);
    if (problem) return { statusCode: 400, error: problem };
    const message = effectiveBody.message.trim().normalize('NFC');
    const normalizedName = effectiveBody.name.trim().normalize('NFC');
    const attendanceCount = effectiveBody.guestCount;
    const requestHash = createHash('sha256').update(JSON.stringify([normalizedName, effectiveBody.attendance, attendanceCount, message])).digest();
    const previous = guest
      ? await client.query('SELECT response, request_hash FROM rsvp_idempotency WHERE guest_ref = $1 AND request_key = $2', [guest.id, body.idempotencyKey])
      : await client.query('SELECT response, request_hash FROM direct_rsvp_idempotency WHERE submission_id = $1 AND request_key = $2', [submissionId, body.idempotencyKey]);
    if (previous.rows.length) {
      if (previous.rows[0].request_hash && !previous.rows[0].request_hash.equals(requestHash)) return guest
        ? { statusCode: 409, code: 'RSVP_ALREADY_SUBMITTED', error: 'Undangan ini sudah digunakan untuk mengisi RSVP.' }
        : { statusCode: 409, code: 'IDEMPOTENCY_KEY_REUSED', error: 'Permintaan telah digunakan untuk data berbeda.' };
      return previous.rows[0].response;
    }
    if (guest) {
      const used = await client.query('SELECT 1 FROM rsvp_responses WHERE guest_ref = $1 LIMIT 1', [guest.id]);
      if (used.rowCount) return { statusCode: 409, code: 'RSVP_ALREADY_SUBMITTED', error: 'Undangan ini sudah digunakan untuk mengisi RSVP.' };
    }
    if (message && guest) {
      const count = await client.query(`SELECT count(*)::int AS count FROM guestbook_messages
        WHERE status <> 'deleted' AND guest_ref = $1`, [guest.id]);
      if (count.rows[0].count >= settings.messagesPerGuest) return { statusCode: 409, error: 'Batas ucapan tercapai. Hapus ucapan untuk memperbarui RSVP.' };
    } else if (message && submissionId) {
      const count = await client.query('SELECT count(*)::int AS count FROM guestbook_messages WHERE status <> \'deleted\' AND submission_id = $1', [submissionId]);
      if (count.rows[0].count >= settings.messagesPerGuest) return { statusCode: 409, error: 'Batas ucapan tercapai. Hapus ucapan untuk memperbarui RSVP.' };
    }
    if (guest) {
      await client.query(`INSERT INTO rsvp_responses (guest_ref, submitter_name, invitation_source, attendance_status, guest_count)
        VALUES ($1, $2, 'personal', $3, $4)`, [guest.id, normalizedName, effectiveBody.attendance, attendanceCount]);
    } else {
      const inserted = await client.query(`INSERT INTO rsvp_responses (guest_ref, submission_id, submitter_name, invitation_source, attendance_status, guest_count)
        VALUES (NULL, $1, $2, 'direct', $3, $4) ON CONFLICT (submission_id) WHERE submission_id IS NOT NULL DO NOTHING RETURNING id`,
      [submissionId, normalizedName, effectiveBody.attendance, attendanceCount]);
      if (!inserted.rowCount) return { statusCode: 409, code: 'RSVP_ALREADY_SUBMITTED', error: 'Permintaan RSVP ini sudah digunakan.' };
    }
    let publication = null;
    if (message) {
      publication = settings.publicationMode === 'auto' ? 'published' : 'pending';
      await client.query(`INSERT INTO guestbook_messages (guest_ref, submission_id, guest_name, message, status, invitation_source, published_at)
        VALUES ($1, $2, $3, $4, $5::varchar, $6, CASE WHEN $5::varchar = 'published' THEN now() ELSE NULL END)`, [guest?.id || null, guest ? null : submissionId, normalizedName, message, publication, guest ? 'personal' : 'direct']);
    }
    const response = { saved: true, attendance: body.attendance, guestCount: attendanceCount, publication };
    if (guest) await client.query('INSERT INTO rsvp_idempotency (guest_ref, request_key, response, request_hash) VALUES ($1, $2, $3, $4)', [guest.id, body.idempotencyKey, response, requestHash]);
    else await client.query('INSERT INTO direct_rsvp_idempotency (submission_id, request_key, response, request_hash) VALUES ($1, $2, $3, $4)', [submissionId, body.idempotencyKey, response, requestHash]);
    return response;
  });
}

module.exports = { DEFAULT_CONFIG, guestForShortCode, guestForToken, myRsvp, myRsvpByShortCode, publicMessages, readSettings, resolveInvitation, rsvpAvailability, submitRsvp, submissionWithVerifiedName, tokenDigest, validateSubmission };
