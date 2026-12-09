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

function normalizeGuestPhone(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Nomor WhatsApp harus berupa teks atau angka.');
  const raw = String(value).trim();
  if (!raw) return '';
  if (raw.length > 32 || !/^\+?[\d\s().-]+$/u.test(raw)) throw new Error('Nomor WhatsApp tidak valid. Gunakan angka, misalnya 081234567890.');
  let digits = raw.replace(/\D/gu, '');
  if (digits.startsWith('00')) throw new Error('Nomor WhatsApp tidak valid.');
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  else if (digits.startsWith('8')) digits = `62${digits}`;
  if (!/^\d{8,15}$/u.test(digits)) throw new Error('Nomor WhatsApp harus berisi 8–15 digit.');
  return digits;
}

function normalizeDistributionPicName(value) {
  if (typeof value !== 'string') throw new Error('Nama PIC harus berupa teks.');
  if (CONTROL_CHARACTERS.test(value)) throw new Error('Nama PIC mengandung karakter kontrol.');
  const name = value.trim().normalize('NFC').replace(/\s+/gu, ' ');
  if (!name) throw new Error('Nama PIC wajib diisi.');
  if (Array.from(name).length > 160) throw new Error('Nama PIC maksimal 160 karakter.');
  return { name, normalizedName: name.toLowerCase() };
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
  const normalizeHeader = (value) => value.toLocaleLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/gu, '').replace(/[^a-z0-9]/gu, '');
  const headers = first.map(normalizeHeader);
  const idIndex = headers.findIndex((value) => ['guestid', 'idtamu'].includes(value));
  const nameIndex = headers.findIndex((value) => ['guestname', 'namaperusahaan', 'namapenerima', 'namatamu', 'namatamuperusahaan', 'namaperusahaanataupenerima', 'name'].includes(value));
  const phoneIndex = headers.findIndex((value) => ['guestphone', 'notelp', 'notelepon', 'nomortelepon', 'nomorhp', 'nohp', 'whatsapp', 'phonenumber', 'phone'].includes(value));
  const picIndex = headers.findIndex((value) => ['pic', 'penanggungjawab', 'picdistribusi', 'distributionpic'].includes(value));
  const hasIds = idIndex >= 0 && nameIndex >= 0;
  const hasHeader = nameIndex >= 0 || idIndex >= 0 || phoneIndex >= 0;
  const dataRows = hasHeader ? rows.slice(1) : rows;
  if (!dataRows.length) throw new Error('File tidak memiliki baris nama.');
  if (dataRows.length + existingGuests.length > MAX_INVITATIONS) {
    throw new Error(`Jumlah undangan akan melebihi batas ${MAX_INVITATIONS}.`);
  }

  const incomingIds = new Set();
  const preview = dataRows.map((fields, index) => {
    const rowNumber = index + (hasHeader ? 2 : 1);
    if (!hasHeader && fields.length > 2) throw new Error(`Baris ${rowNumber} harus berisi nama dan, opsional, nomor WhatsApp.`);
    let guestId;
    let rawName;
    if (hasIds) {
      guestId = fields[idIndex].trim();
      rawName = fields[nameIndex];
      if (!guestId || guestId.length > 128 || CONTROL_CHARACTERS.test(guestId)) throw new Error(`ID pada baris ${index + 2} kosong, terlalu panjang, atau memiliki karakter kontrol.`);
      if (existingIds.has(guestId) || incomingIds.has(guestId)) throw new Error(`ID pada baris ${index + 2} duplikat.`);
      incomingIds.add(guestId);
    } else {
      rawName = hasHeader ? fields[nameIndex] : fields[0];
    }
    const normalized = normalizeGuestName(rawName);
    let phoneNumber = '';
    try { phoneNumber = normalizeGuestPhone(hasHeader ? (phoneIndex >= 0 ? fields[phoneIndex] : '') : (fields[1] || '')); }
    catch (error) { throw new Error(`Nomor WhatsApp pada baris ${rowNumber}: ${error.message}`); }
    let distributionPic = '';
    const rawPic = hasHeader && picIndex >= 0 ? String(fields[picIndex] || '') : '';
    if (rawPic.trim()) {
      try { distributionPic = normalizeDistributionPicName(rawPic).name; }
      catch (error) { throw new Error(`PIC pada baris ${rowNumber}: ${error.message}`); }
    }
    return { guestId, guestName: normalized.name, phoneNumber, distributionPic, originalName: rawName, changed: normalized.changed };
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
    let phoneNumber = '';
    try { phoneNumber = normalizeGuestPhone(guest.phoneNumber); }
    catch (error) { throw new Error(`Nomor WhatsApp pada baris ${index + 1}: ${error.message}`); }
    let distributionPic = '';
    if (guest.distributionPic !== undefined && guest.distributionPic !== null && guest.distributionPic !== '') {
      try { distributionPic = normalizeDistributionPicName(String(guest.distributionPic)).name; }
      catch (error) { throw new Error(`PIC pada baris ${index + 1}: ${error.message}`); }
    }
    return { guestId, guestName, phoneNumber, phoneNumberProvided: Object.hasOwn(guest, 'phoneNumber'),
      distributionPicProvided: Object.hasOwn(guest, 'distributionPic'), distributionPic };
  });
}

function safeCsvCell(value) {
  let text = String(value ?? '');
  if (/^[\t\r ]*[=+@-]/u.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function exportCsv(guests) {
  const header = ['guestId', 'guestName', 'phoneNumber', 'invitationUrl', 'status', 'expiresAt', 'urlStatus'];
  const lines = [header.map(safeCsvCell).join(',')];
  for (const guest of guests) {
    const expiry = guest.expiresAt || '';
    const urlStatus = !guest.invitationUrl ? 'Menunggu URL'
      : expiry && Date.parse(expiry) <= Date.now() ? 'Kedaluwarsa' : 'Aktif';
    lines.push([
      guest.guestId,
      guest.guestName,
      guest.phoneNumber || '',
      guest.invitationUrl || '',
      guest.invitationUrl ? 'URL nama dibuat' : 'Menunggu URL',
      expiry,
      urlStatus
    ].map(safeCsvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

const api = { MAX_INVITATIONS, MAX_NAME_LENGTH, adminPath, exportCsv, nextGuestId, normalizeDistributionPicName, normalizeGuestName, normalizeGuestPhone, normalizeGoogleDriveVideoUrl, parseCsv, previewImport, validateGuestBatch };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof globalThis !== 'undefined') globalThis.InvitationManagerCore = api;
