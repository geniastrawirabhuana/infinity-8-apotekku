'use strict';

const { buildXlsx } = require('./xlsx-workbook');

const DEFAULT_WHATSAPP_INVITATION_TEMPLATE = `Yth. Bapak/Ibu {nama_penerima},

Dengan hormat,

Dalam rangka memperingati *{nama_acara}*, kami dengan penuh sukacita mengundang Bapak/Ibu untuk hadir dan menjadi bagian dari momen istimewa perjalanan ApotekKU.

Mengusung tema *\u201C{tema_acara}\u201D*, perayaan ini menjadi momentum untuk berbagi kepedulian, mempererat kebersamaan, serta merayakan perjalanan dan pertumbuhan ApotekKU.

Kami berharap Bapak/Ibu berkenan hadir pada acara yang akan diselenggarakan pada:

{emoji_calendar} *{tanggal_acara}*
{emoji_registration} *Registrasi: {jam_registrasi}*
{emoji_event} *Acara: {jam_mulai} – {jam_selesai}*
{emoji_location} *{lokasi}*
{emoji_dresscode} *Dress Code: {dress_code}*
{emoji_phone} *Narahubung: {no_telp}*

Untuk melihat undangan, mengetahui detail lengkap rangkaian acara, sekaligus melakukan *konfirmasi kehadiran (RSVP)*, silakan mengakses tautan berikut:

{emoji_link} {url_undangan}

Mohon kesediaan Bapak/Ibu untuk mengisi formulir konfirmasi kehadiran yang tersedia pada halaman tersebut. Pastikan seluruh data telah diisi dengan benar, kemudian pilih Submit/Kirim untuk menyelesaikan proses konfirmasi agar kehadiran Bapak/Ibu tercatat oleh panitia.

Merupakan suatu kehormatan bagi kami apabila Bapak/Ibu berkenan hadir dan turut merayakan momen istimewa ini bersama keluarga besar ApotekKU.

Atas perhatian dan kesediaan Bapak/Ibu, kami mengucapkan terima kasih.

Salam hangat,
*Panitia INFINITY 8 ApotekKU*{emoji_heart}`;

const EMOJI_PLACEHOLDERS = Object.freeze({
  emoji_calendar: String.fromCodePoint(0x1F4C5), emoji_registration: String.fromCodePoint(0x1F558),
  emoji_event: String.fromCodePoint(0x1F565), emoji_location: String.fromCodePoint(0x1F4CD),
  emoji_dresscode: String.fromCodePoint(0x1F454), emoji_phone: String.fromCodePoint(0x1F4DE),
  emoji_link: String.fromCodePoint(0x1F517), emoji_heart: String.fromCodePoint(0x2764, 0xFE0F)
});

const VARIABLE_NAMES = new Set([
  'nama_penerima', 'url_undangan', 'nama_acara', 'tema_acara', 'tanggal_acara',
  'jam_registrasi', 'jam_mulai', 'jam_selesai', 'lokasi', 'dress_code', 'no_telp', ...Object.keys(EMOJI_PLACEHOLDERS)
]);

function normalizedContactPhone(content = {}) {
  if (content.contact?.active !== true) return '';
  let phone = String(content.contact.whatsapp || '').replace(/\D/gu, '');
  if (phone.startsWith('0')) phone = `62${phone.slice(1)}`;
  if (phone.startsWith('8')) phone = `62${phone}`;
  return /^\d{8,15}$/u.test(phone) ? phone : '';
}

function hasDamagedUnicode(value) {
  return typeof value !== 'string' || /\uFFFD|\u00ef\u00bf\u00bd|\u00f0\u0178|\u00e2\u20ac|\u00e2\u009d|\u00ef\u00b8|\u00c3[\u0080-\u00bf]|\u00c2[\u0080-\u00bf]/u.test(value) || !isWellFormedUnicode(value);
}

function isWellFormedUnicode(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) return false;
      index += 1;
    } else if (code >= 0xDC00 && code <= 0xDFFF) return false;
  }
  return true;
}

function validateWhatsAppTemplate(value, options = {}) {
  if (typeof value !== 'string' || !value.trim() || value.length > 12_000
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) throw new Error('Template WhatsApp tidak valid.');
  const normalized = (options.repairLegacy === true ? repairBrokenCaptionIcons(value) : value).replace(/\\(?=\r?\n)/gu, '');
  if (hasDamagedUnicode(normalized)) throw new Error('Template WhatsApp mengandung karakter rusak. Gunakan Pulihkan Template Default atau ganti karakter tersebut sebelum menyimpan.');
  const variables = [...normalized.matchAll(/\{([^{}]+)\}/gu)].map((match) => match[1]);
  if (variables.some((name) => !VARIABLE_NAMES.has(name))) throw new Error('Template berisi variabel yang tidak didukung.');
  return normalized;
}

function repairBrokenCaptionIcons(value) {
  const cleaned = value
    .replace(/\u00e2\u20ac\u0153/gu, '\u201c')
    .replace(/\u00e2\u20ac\u009d/gu, '\u201d')
    .replace(/\u00e2\u20ac\u0093|\u00e2\u20ac\u2013/gu, '\u2013');
  return cleaned.split(/\r?\n/u).map((line) => {
    const hasReplacement = line.includes('\uFFFD');
    const hasMojibake = /\u00ef\u00bf\u00bd|\u00f0\u0178|\u00e2\u009d|\u00ef\u00b8/u.test(line);
    if (!hasReplacement && !hasMojibake) return line;
    let icon = '';
    if (/\{tanggal_acara\}|tanggal|desember|januari|februari/iu.test(line)) icon = '{emoji_calendar}';
    else if (/registrasi/iu.test(line)) icon = '{emoji_registration}';
    else if (/\{jam_mulai\}|\bacara\s*:/iu.test(line)) icon = '{emoji_event}';
    else if (/\{lokasi\}|harris|hotel|alamat/iu.test(line)) icon = '{emoji_location}';
    else if (/dress\s*code/iu.test(line)) icon = '{emoji_dresscode}';
    else if (/narahubung|no_telp/iu.test(line)) icon = '{emoji_phone}';
    else if (/\{url_undangan\}|https?:\/\//iu.test(line)) icon = '{emoji_link}';
    else if (/panitia/iu.test(line)) icon = '{emoji_heart}';
    if (!icon) return line;
    const damagedEmoji = /(?:\uFFFD+|\u00ef\u00bf\u00bd+|\u00f0\u0178[^\s*]*|\u00e2\u009d[^\s*]*|\u00ef\u00b8[^\s*]*)/u;
    if (/panitia/iu.test(line)) return line.replace(/(?:\uFFFD+|\u00ef\u00bf\u00bd+|\u00f0\u0178[^\s*]*|\u00e2\u009d[^\s*]*|\u00ef\u00b8[^\s*]*)$/u, icon);
    return line.replace(damagedEmoji, icon);
  }).join('\n');
}

function formatEventDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value || '')) return '';
  const [year, month, day] = value.split('-').map(Number);
  return new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Makassar' })
    .format(new Date(Date.UTC(year, month - 1, day, 4)));
}

function captionVariables(content = {}, guest = {}) {
  const event = content.event || {};
  const location = content.location || {};
  return {
    nama_penerima: String(guest.guest_name || ''),
    url_undangan: String(guest.invitation_url || ''),
    nama_acara: String(event.name || ''),
    tema_acara: String(event.theme || ''),
    tanggal_acara: formatEventDate(event.date),
    jam_registrasi: event.registrationTime ? `${event.registrationTime} WITA` : '',
    jam_mulai: event.startTime ? `${event.startTime} WITA` : '',
    jam_selesai: event.endTime ? `${event.endTime} WITA` : '',
    lokasi: String(location.venue || ''),
    dress_code: String(event.dressCode || ''),
    no_telp: normalizedContactPhone(content) ? `+${normalizedContactPhone(content)}` : ''
  };
}

function renderWhatsAppCaption(template, content, guest) {
  const checked = validateWhatsAppTemplate(template || DEFAULT_WHATSAPP_INVITATION_TEMPLATE, { repairLegacy: true });
  const variables = captionVariables(content, guest);
  const withOptionalPhone = variables.no_telp ? checked : checked.split(/\r?\n/u).filter((line) => !line.includes('{no_telp}')).join('\n');
  const caption = withOptionalPhone.replace(/\{([a-z_]+)\}/gu, (_match, key) => variables[key] ?? EMOJI_PLACEHOLDERS[key] ?? '');
  if (hasDamagedUnicode(caption)) throw new Error('Caption WhatsApp mengandung karakter Unicode rusak. Pulihkan atau perbaiki template sebelum menyalin, membagikan, atau mengekspor.');
  return caption;
}

function prepareInvitationRows(rows, publishedContent, now = Date.now()) {
  const template = publishedContent?.whatsappInvitation?.template || DEFAULT_WHATSAPP_INVITATION_TEMPLATE;
  return rows.map((row) => {
    const expiresAt = row.expires_at ? new Date(row.expires_at).getTime() : 0;
    const expired = !expiresAt || expiresAt <= now;
    const disabled = row.invitation_status === 'void' || !row.invitation_url;
    const warning = disabled ? (row.invitation_status === 'void' ? 'Undangan tidak aktif.' : 'URL belum dibuat.') : expired ? 'URL kedaluwarsa; perbarui masa berlaku sebelum membagikan.' : '';
    let caption = null;
    let finalWarning = warning;
    if (!warning) {
      try { caption = renderWhatsAppCaption(template, publishedContent, row); }
      catch (error) { finalWarning = error.message; }
    }
    const recipientPhone = /^\d{8,15}$/u.test(String(row.phone_number || '')) ? String(row.phone_number) : '';
    const shareUrl = caption ? createWhatsAppShareUrl(recipientPhone, caption) : null;
    return {
      guest_id: row.guest_id, guest_name: row.guest_name, phone_number: recipientPhone, invitation_url: row.invitation_url || '',
      expires_at: row.expires_at, url_status: disabled ? 'inactive' : expired ? 'expired' : 'active',
      caption, share_url: shareUrl,
      warning: finalWarning
    };
  });
}

function createWhatsAppShareUrl(phone, caption) {
  const url = new URL('https://web.whatsapp.com/send');
  const params = new URLSearchParams();
  if (phone) params.set('phone', phone);
  params.set('text', caption);
  url.search = params.toString();
  return url.toString();
}

function safeCsvCell(value) {
  let text = String(value ?? '');
  if (/^[\t\r ]*[=+@-]/u.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function exportCaptionsCsv(rows) {
  assertExportCaptionsSafe(rows);
  const header = ['Guest ID', 'Nama Penerima', 'No Telepon Tujuan', 'URL Undangan', 'Masa Berlaku', 'Status URL', 'Caption WhatsApp Lengkap', 'Link Bagikan WhatsApp'];
  const body = rows.map((row) => [row.guest_id, row.guest_name, row.phone_number, row.invitation_url, row.expires_at || '', row.url_status, row.caption || row.warning, row.share_url || '']);
  return `\uFEFF${[header, ...body].map((line) => line.map(safeCsvCell).join(',')).join('\r\n')}`;
}

function exportCaptionsXlsx(rows) {
  assertExportCaptionsSafe(rows);
  const header = ['Guest ID', 'Nama Penerima', 'No Telepon Tujuan', 'URL Undangan', 'Masa Berlaku', 'Status URL', 'Caption WhatsApp Lengkap', 'Link Bagikan WhatsApp'];
  const body = rows.map((row) => [row.guest_id, row.guest_name, row.phone_number, row.invitation_url, row.expires_at || '', row.url_status, row.caption || row.warning, row.share_url || '']);
  return buildXlsx([header, ...body], { wrapColumns: [7] });
}

function assertExportCaptionsSafe(rows) {
  if (!Array.isArray(rows) || rows.some((row) => row.caption && hasDamagedUnicode(row.caption))) throw new Error('Ekspor dibatalkan: ada caption dengan karakter Unicode rusak. Perbaiki template lalu coba kembali.');
}

module.exports = { DEFAULT_WHATSAPP_INVITATION_TEMPLATE, EMOJI_PLACEHOLDERS, VARIABLE_NAMES, captionVariables, exportCaptionsCsv, exportCaptionsXlsx, hasDamagedUnicode, prepareInvitationRows, renderWhatsAppCaption, repairBrokenCaptionIcons, validateWhatsAppTemplate };
