'use strict';

const { EVENT_EXPIRY_MS } = require('./invitations');

const INVITATION_EXPIRY_SETTING = 'invitation_expiry_at';
const WITA_OFFSET_MS = 8 * 60 * 60 * 1000;

function parseWitaExpiry(date, time, now = Date.now()) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date)
    || typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/u.test(time)) {
    throw Object.assign(new Error('Tanggal dan jam kedaluwarsa WITA tidak valid.'), { statusCode: 400 });
  }
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const utc = Date.UTC(year, month - 1, day, hour, minute) - WITA_OFFSET_MS;
  const local = new Date(utc + WITA_OFFSET_MS).toISOString();
  if (local.slice(0, 10) !== date || local.slice(11, 16) !== time || !Number.isSafeInteger(utc) || utc <= now) {
    throw Object.assign(new Error('Masa berlaku harus merupakan waktu WITA yang valid dan masih akan datang.'), { statusCode: 400 });
  }
  return utc;
}

function parseStoredExpiry(value) {
  if (value === undefined || value === null) return EVENT_EXPIRY_MS;
  const timestamp = Date.parse(value);
  if (!Number.isSafeInteger(timestamp)) throw new Error('Pengaturan masa berlaku undangan tidak valid.');
  return timestamp;
}

function witaParts(timestamp) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Makassar', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { date: `${values.year}-${values.month}-${values.day}`, time: `${values.hour}:${values.minute}` };
}

async function readDefaultInvitationExpiry(client) {
  const result = await client.query('SELECT setting_value FROM event_settings WHERE setting_key = $1', [INVITATION_EXPIRY_SETTING]);
  return parseStoredExpiry(result.rows[0]?.setting_value);
}

module.exports = { INVITATION_EXPIRY_SETTING, parseStoredExpiry, parseWitaExpiry, readDefaultInvitationExpiry, witaParts };
