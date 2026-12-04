'use strict';

const { createHash } = require('node:crypto');
const { validateInvitationClaims } = require('./invitations');
const { withTransaction } = require('./event-db');

const DEFAULT_CONFIG = Object.freeze({ guestbookEnabled: true, maxMessageLength: 500, publicPageSize: 5 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const settingKeys = ['guestbook_enabled', 'publication_mode', 'max_message_length', 'messages_per_guest', 'public_page_size'];

function tokenDigest(token) { return createHash('sha256').update(token).digest(); }

async function readSettings(client) {
  const result = await client.query('SELECT setting_key, setting_value FROM event_settings WHERE setting_key = ANY($1)', [settingKeys]);
  const values = Object.fromEntries(result.rows.map(({ setting_key, setting_value }) => [setting_key, setting_value]));
  return {
    guestbookEnabled: values.guestbook_enabled === 'true',
    publicationMode: values.publication_mode === 'auto' ? 'auto' : 'manual',
    maxMessageLength: Math.min(500, Math.max(1, Number(values.max_message_length) || 500)),
    messagesPerGuest: Math.min(50, Math.max(1, Number(values.messages_per_guest) || 3)),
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
    FROM guestbook_messages WHERE status = 'published'
    AND ($1::timestamptz IS NULL OR (created_at, id) < ($1::timestamptz, $2::uuid))
    ORDER BY created_at DESC, id DESC LIMIT 6`, [cursor?.[0] || null, cursor?.[1] || null]);
  const page = result.rows.slice(0, 5);
  const total = await pool.query("SELECT count(*)::integer AS total FROM guestbook_messages WHERE status = 'published'");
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
  if (typeof body.idempotencyKey !== 'string' || !UUID.test(body.idempotencyKey)) return 'Permintaan tidak valid.';
  if (typeof body.message !== 'string') return 'Ucapan tidak valid.';
  const message = body.message.trim().normalize('NFC');
  if (Array.from(message).length > settings.maxMessageLength || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(message)) return 'Ucapan terlalu panjang atau mengandung karakter tidak valid.';
  if (message && !settings.guestbookEnabled) return 'Pengiriman ucapan sedang dinonaktifkan. Hapus ucapan untuk mengirim RSVP.';
  if (body.attendance === 'attending' && ![1, 2, 3].includes(body.guestCount)) return 'Pilih jumlah tamu yang valid.';
  return null;
}

async function guestForToken(client, token, secret, now) {
  const claims = validateInvitationClaims(token, secret, now);
  if (!claims.valid) return null;
  const result = await client.query(`SELECT g.id, g.guest_id, g.guest_name FROM guests g
    WHERE g.invitation_status <> 'void' AND
      ((g.token_digest = $1 AND g.guest_id = $2 AND g.guest_name = $3)
       OR EXISTS (SELECT 1 FROM guest_token_claims t WHERE t.token_digest = $1 AND t.guest_ref = g.id
         AND t.guest_id = $2 AND t.guest_name = $3))`, [tokenDigest(token), claims.guest.id, claims.guest.name]);
  return result.rows[0] || null;
}

async function myRsvp(pool, token, secret, now = Date.now()) {
  const guest = await guestForToken(pool, token, secret, now);
  if (!guest) return { error: 'Undangan belum terdaftar untuk RSVP.', statusCode: 403 };
  const result = await pool.query('SELECT attendance_status, guest_count, updated_at FROM rsvp_responses WHERE guest_ref = $1', [guest.id]);
  return { attendance: result.rows[0]?.attendance_status || null, guestCount: result.rows[0]?.guest_count ?? null, updatedAt: result.rows[0]?.updated_at || null };
}

async function submitRsvp(pool, body, secret, now = Date.now()) {
  if (typeof body?.token !== 'string' || body.token.length > 4096) return { statusCode: 403, error: 'Undangan tidak valid.' };
  return withTransaction(pool, async (client) => {
    const guest = await guestForToken(client, body.token, secret, now);
    if (!guest) return { statusCode: 403, error: 'Undangan belum terdaftar untuk RSVP.' };
    await client.query('SELECT id FROM guests WHERE id = $1 FOR UPDATE', [guest.id]);
    const settings = await readSettings(client);
    const problem = validateSubmission(body, settings);
    if (problem) return { statusCode: 400, error: problem };
    const message = body.message.trim().normalize('NFC');
    const requestHash = createHash('sha256').update(JSON.stringify([body.attendance, body.attendance === 'not_attending' ? 0 : body.guestCount, message])).digest();
    const previous = await client.query('SELECT response, request_hash FROM rsvp_idempotency WHERE guest_ref = $1 AND request_key = $2', [guest.id, body.idempotencyKey]);
    if (previous.rows.length) {
      if (previous.rows[0].request_hash && !previous.rows[0].request_hash.equals(requestHash)) return { statusCode: 409, error: 'Permintaan telah digunakan untuk data berbeda.' };
      return previous.rows[0].response;
    }
    if (message) {
      const count = await client.query("SELECT count(*)::integer AS count FROM guestbook_messages WHERE guest_ref = $1 AND status <> 'deleted'", [guest.id]);
      if (count.rows[0].count >= settings.messagesPerGuest) return { statusCode: 409, error: 'Batas ucapan tercapai. Hapus ucapan untuk memperbarui RSVP.' };
    }
    await client.query(`INSERT INTO rsvp_responses (guest_ref, attendance_status, guest_count)
      VALUES ($1, $2, $3) ON CONFLICT (guest_ref) DO UPDATE SET attendance_status = EXCLUDED.attendance_status,
      guest_count = EXCLUDED.guest_count, updated_at = now()`, [guest.id, body.attendance, body.attendance === 'not_attending' ? 0 : body.guestCount]);
    let publication = null;
    if (message) {
      publication = settings.publicationMode === 'auto' ? 'published' : 'pending';
      await client.query(`INSERT INTO guestbook_messages (guest_ref, guest_name, message, status, published_at)
        VALUES ($1, $2, $3, $4::varchar, CASE WHEN $4::varchar = 'published' THEN now() ELSE NULL END)`, [guest.id, guest.guest_name, message, publication]);
    }
    const response = { saved: true, attendance: body.attendance, publication };
    await client.query('INSERT INTO rsvp_idempotency (guest_ref, request_key, response, request_hash) VALUES ($1, $2, $3, $4)', [guest.id, body.idempotencyKey, response, requestHash]);
    return response;
  });
}

module.exports = { DEFAULT_CONFIG, guestForToken, myRsvp, publicMessages, readSettings, submitRsvp, tokenDigest, validateSubmission };
