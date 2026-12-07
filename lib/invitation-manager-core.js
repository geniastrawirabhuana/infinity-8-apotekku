'use strict';

const MAX_INVITATIONS = 150;
const MAX_NAME_LENGTH = 80;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u;
const adminPath = (value) => (globalThis.location?.pathname?.startsWith('/admin') ? `/admin${value}` : value);

function normalizeGuestName(value) {
  if (typeof value !== 'string') throw new Error('Nama harus berupa teks.');
  if (CONTROL_CHARACTERS.test(value)) throw new Error('Nama mengandung karakter kontrol.');
  const name = value.trim().normalize('NFC');
  if (!name) throw new Error('Nama wajib diisi.');
  if (Array.from(name).length > MAX_NAME_LENGTH) throw new Error(`Nama maksimal ${MAX_NAME_LENGTH} karakter.`);
  return { name, changed: name !== value };
}

function normalizeGoogleDriveVideoUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 2048) return '';
  let url;
  try { url = new URL(value); } catch { return ''; }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'drive.google.com' || url.username || url.password) return '';
  let id = '';
  const filePath = url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]{10,200})\/(?:view|preview)\/?$/u);
  if (filePath) id = filePath[1];
  else if (url.pathname === '/open') id = url.searchParams.get('id') || '';
  if (!/^[A-Za-z0-9_-]{10,200}$/u.test(id)) return '';
  const preview = new URL(`https://drive.google.com/file/d/${id}/preview`);
  const resourceKey = url.searchParams.get('resourcekey') || url.searchParams.get('resourceKey') || '';
  if (resourceKey && /^[A-Za-z0-9_-]{1,200}$/u.test(resourceKey)) preview.searchParams.set('resourcekey', resourceKey);
  return preview.toString();
}

function nextGuestId(usedIds) {
  const used = usedIds instanceof Set ? usedIds : new Set(usedIds);
  for (let number = 1; number <= MAX_INVITATIONS; number += 1) {
    const id = `G${String(number).padStart(3, '0')}`;
    if (!used.has(id)) return id;
  }
  throw new Error(`Maksimal ${MAX_INVITATIONS} undangan.`);
}

function parseCsv(source) {
  if (typeof source !== 'string') throw new Error('Isi CSV tidak valid.');
  const text = source.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  let closedQuote = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        value += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        value += character;
      }
      continue;
    }

    if (character === '"') {
      if (value || closedQuote) throw new Error('CSV memiliki tanda kutip yang tidak valid.');
      quoted = true;
    } else if (character === ',') {
      row.push(value);
      value = '';
      closedQuote = false;
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      row.push(value);
      if (row.some((field) => field.trim())) rows.push(row);
      row = [];
      value = '';
      closedQuote = false;
    } else {
      if (closedQuote) throw new Error('CSV memiliki teks setelah tanda kutip penutup.');
      value += character;
    }
  }

  if (quoted) throw new Error('CSV memiliki tanda kutip yang belum ditutup.');
  row.push(value);
  if (row.some((field) => field.trim())) rows.push(row);
  return rows;
}

function previewImport(source, existingGuests = []) {
  const rows = parseCsv(source);
  if (!rows.length) throw new Error('File tidak berisi nama undangan.');

  const existingIds = new Set(existingGuests.map((guest) => guest.guestId));
  const first = rows[0].map((field) => field.trim());
  const hasIds = first.length === 2 && first[0] === 'guestId' && first[1] === 'guestName';
  const hasNameHeader = first.length === 1 && ['guestName', 'Nama Perusahaan', 'Nama Penerima', 'name']
    .some((header) => header.toLocaleLowerCase() === first[0].toLocaleLowerCase());
  const dataRows = hasIds || hasNameHeader ? rows.slice(1) : rows;
  if (!dataRows.length) throw new Error('File tidak memiliki baris nama.');
  if (dataRows.length + existingGuests.length > MAX_INVITATIONS) {
    throw new Error(`Jumlah undangan akan melebihi batas ${MAX_INVITATIONS}.`);
  }

  const incomingIds = new Set();
  const preview = dataRows.map((fields, index) => {
    if (hasIds && fields.length !== 2) throw new Error(`Baris ${index + (hasIds ? 2 : 1)} harus berisi dua kolom.`);
    if (!hasIds && fields.length !== 1) throw new Error(`Baris ${index + 1} harus berisi satu kolom nama.`);
    let guestId;
    let rawName;
    if (hasIds) {
      guestId = fields[0].trim();
      rawName = fields[1];
      if (!guestId || guestId.length > 128 || CONTROL_CHARACTERS.test(guestId)) throw new Error(`ID pada baris ${index + 2} kosong, terlalu panjang, atau memiliki karakter kontrol.`);
      if (existingIds.has(guestId) || incomingIds.has(guestId)) throw new Error(`ID pada baris ${index + 2} duplikat.`);
      incomingIds.add(guestId);
    } else {
      rawName = fields[0];
    }
    const normalized = normalizeGuestName(rawName);
    return { guestId, guestName: normalized.name, originalName: rawName, changed: normalized.changed };
  });

  if (!hasIds) {
    const used = new Set(existingIds);
    for (const item of preview) {
      item.guestId = nextGuestId(used);
      used.add(item.guestId);
    }
  }
  return preview;
}

function validateGuestBatch(guests) {
  if (!Array.isArray(guests) || guests.length < 1 || guests.length > MAX_INVITATIONS) {
    throw new Error(`Jumlah undangan harus antara 1 dan ${MAX_INVITATIONS}.`);
  }
  const ids = new Set();
  return guests.map((guest, index) => {
    if (!guest || typeof guest !== 'object' || Array.isArray(guest)) throw new Error(`Data baris ${index + 1} tidak valid.`);
    const guestId = typeof guest.guestId === 'string' ? guest.guestId.trim() : '';
    if (!guestId || guestId.length > 128 || CONTROL_CHARACTERS.test(guestId)) throw new Error(`ID pada baris ${index + 1} tidak valid.`);
    if (ids.has(guestId)) throw new Error(`ID pada baris ${index + 1} duplikat.`);
    ids.add(guestId);
    const { name: guestName } = normalizeGuestName(guest.guestName);
    return { guestId, guestName };
  });
}

function safeCsvCell(value) {
  let text = String(value ?? '');
  if (/^[\t\r ]*[=+@-]/u.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function exportCsv(guests) {
  const header = ['guestId', 'guestName', 'invitationUrl', 'status', 'expiresAt', 'urlStatus'];
  const lines = [header.map(safeCsvCell).join(',')];
  for (const guest of guests) {
    const expiry = guest.expiresAt || '';
    const urlStatus = !guest.invitationUrl ? 'Menunggu token'
      : expiry && Date.parse(expiry) <= Date.now() ? 'Kedaluwarsa' : 'Aktif';
    lines.push([
      guest.guestId,
      guest.guestName,
      guest.invitationUrl || '',
      guest.invitationUrl ? 'Token dibuat' : 'Menunggu token',
      expiry,
      urlStatus
    ].map(safeCsvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

const api = { MAX_INVITATIONS, MAX_NAME_LENGTH, adminPath, exportCsv, nextGuestId, normalizeGuestName, normalizeGoogleDriveVideoUrl, parseCsv, previewImport, validateGuestBatch };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof globalThis !== 'undefined') globalThis.InvitationManagerCore = api;
