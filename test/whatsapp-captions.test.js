'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_WHATSAPP_INVITATION_TEMPLATE,
  exportCaptionsCsv,
  exportCaptionsXlsx,
  prepareInvitationRows,
  renderWhatsAppCaption,
  validateWhatsAppTemplate
} = require('../lib/whatsapp-captions');
const { parseXlsxGuestCsv, readZipEntries } = require('../lib/xlsx-workbook');

const content = {
  event: { name: 'Acara Contoh', theme: 'Bersama Peduli', date: '2027-01-03', registrationTime: '09:00', startTime: '10:00', endTime: '12:00', dressCode: 'Batik' },
  location: { venue: 'Aston Denpasar' },
  contact: { whatsapp: '081234567890', active: true },
  whatsappInvitation: { template: DEFAULT_WHATSAPP_INVITATION_TEMPLATE }
};

test('WhatsApp template supports the approved variables and WITA event details', () => {
  const rendered = renderWhatsAppCaption(DEFAULT_WHATSAPP_INVITATION_TEMPLATE, content, {
    guest_name: 'Tamu Contoh', invitation_url: 'https://infinity8.apotekku.com/u/tamu-contoh'
  });
  assert.match(rendered, /Yth\. Bapak\/Ibu Tamu Contoh/u);
  assert.match(rendered, /3 Januari 2027/u);
  assert.match(rendered, /09:00/u);
  assert.match(rendered, /Aston Denpasar/u);
  assert.match(rendered, /Narahubung: \+6281234567890/u);
  assert.match(rendered, /https:\/\/infinity8\.apotekku\.com\/u\/tamu-contoh/u);
  assert.match(rendered, /📅/u);
  assert.match(rendered, /❤️/u);
  assert.match(rendered, /📅[^\n]*\n🕘/u);
  assert.doesNotMatch(rendered, /\\\n/u);
  assert.throws(() => validateWhatsAppTemplate('Unknown {token_secret}'), /variabel/u);
});

test('WO-066 default template keeps emoji placeholders ASCII and renders exact approved Unicode code points', () => {
  const expected = [0x1F4C5, 0x1F558, 0x1F565, 0x1F4CD, 0x1F454, 0x1F4DE, 0x1F517, 0x2764, 0xFE0F];
  const template = DEFAULT_WHATSAPP_INVITATION_TEMPLATE;
  for (const key of ['calendar', 'registration', 'event', 'location', 'dresscode', 'phone', 'link', 'heart']) {
    assert.ok(template.includes(`{emoji_${key}}`));
  }
  assert.equal(template.includes('\uFFFD'), false);
  const rendered = renderWhatsAppCaption(template, content, { guest_name: 'Synthetic', invitation_url: 'https://infinity8.apotekku.com/u/synthetic' });
  for (const point of expected) assert.ok(rendered.includes(String.fromCodePoint(point)), `Missing U+${point.toString(16).toUpperCase()}`);
  assert.equal([...rendered].some((character) => character.codePointAt(0) === 0xFFFD), false);
  assert.equal(new URL(`https://wa.me/?text=${encodeURIComponent(rendered)}`).searchParams.get('text'), rendered);
  const [row] = prepareInvitationRows([{ guest_id: 'G098', guest_name: 'Synthetic', invitation_status: 'created', invitation_url: 'https://infinity8.apotekku.com/u/synthetic', expires_at: '2027-01-01T00:00:00Z' }], content, Date.parse('2026-12-01T00:00:00Z'));
  const csv = exportCaptionsCsv([row]);
  assert.ok(csv.includes(String.fromCodePoint(0x1F4C5)));
  const xlsx = exportCaptionsXlsx([row]);
  assert.ok(readZipEntries(xlsx).get('xl/worksheets/sheet1.xml').includes(String.fromCodePoint(0x1F4C5)));
});

test('WO-066 damaged final values are blocked from sharing and export', () => {
  assert.throws(() => renderWhatsAppCaption('{nama_penerima}', content, { guest_name: 'Bad\uFFFDName' }), /Unicode rusak/u);
  assert.throws(() => renderWhatsAppCaption('{nama_penerima}', content, { guest_name: `Bad${String.fromCharCode(0xD800)}Name` }), /Unicode rusak/u);
  const [row] = prepareInvitationRows([{ guest_id: 'G099', guest_name: 'Bad\uFFFDName', invitation_status: 'created', invitation_url: 'https://infinity8.apotekku.com/u/synthetic', expires_at: '2027-01-01T00:00:00Z' }], content, Date.parse('2026-12-01T00:00:00Z'));
  assert.equal(row.caption, null);
  assert.equal(row.share_url, null);
  assert.match(row.warning, /Unicode rusak/u);
});

test('WhatsApp shares target the recipient phone, or opens the recipient chooser when no phone is stored', () => {
  const row = { guest_id: 'G001', guest_name: 'Tamu', invitation_status: 'created', invitation_url: 'https://infinity8.apotekku.com/u/tamu', expires_at: '2027-01-01T00:00:00Z' };
  const [targeted] = prepareInvitationRows([row], content, Date.parse('2026-12-01T00:00:00Z'));
  const target = new URL(targeted.share_url);
  assert.equal(target.origin + target.pathname, 'https://web.whatsapp.com/send');
  assert.equal(target.searchParams.has('phone'), false);
  assert.match(target.searchParams.get('text'), /Narahubung: \+6281234567890/u);

  const [recipientTarget] = prepareInvitationRows([{ ...row, phone_number: '6281398765432' }], content, Date.parse('2026-12-01T00:00:00Z'));
  const recipientUrl = new URL(recipientTarget.share_url);
  assert.equal(recipientUrl.pathname, '/send');
  assert.equal(recipientUrl.searchParams.get('phone'), '6281398765432');
  assert.equal(recipientUrl.searchParams.get('text'), recipientTarget.caption);
  assert.equal(recipientTarget.phone_number, '6281398765432');

  const [generic] = prepareInvitationRows([row], { ...content, contact: { whatsapp: '081234567890', active: false } }, Date.parse('2026-12-01T00:00:00Z'));
  assert.equal(new URL(generic.share_url).pathname, '/send');
  assert.doesNotMatch(generic.caption, /Narahubung:/u);
});

test('WhatsApp share phone is normalized to international digits without a plus sign', () => {
  const [row] = prepareInvitationRows([{ guest_id: 'G010', guest_name: 'PT Nomor', phone_number: '0812-3456-7890', invitation_status: 'created', invitation_url: 'https://infinity8.apotekku.com/u/pt-nomor', expires_at: '2027-01-01T00:00:00Z' }], content, Date.parse('2026-12-01T00:00:00Z'));
  assert.equal(row.phone_number, '6281234567890');
  assert.equal(new URL(row.share_url).searchParams.get('phone'), '6281234567890');
});

test('WhatsApp template normalizes Markdown escaped line breaks into clean message lines', () => {
  const rendered = renderWhatsAppCaption('Tanggal: *{tanggal_acara}*\\\nJam: *{jam_mulai}*', content, {
    guest_name: 'Tamu Contoh', invitation_url: 'https://infinity8.apotekku.com/u/tamu-contoh'
  });
  assert.match(rendered, /3 Januari 2027[\s\S]*Jam:/u);
  assert.doesNotMatch(rendered, /\\\n/u);
});

test('WhatsApp caption repairs replacement-character icons from older administrator templates', () => {
  const broken = '� *{tanggal_acara}*\n� *Registrasi: {jam_registrasi}*\n� *Acara: {jam_mulai} – {jam_selesai}*\n� *{lokasi}*\n� *Dress Code: {dress_code}*\n� {url_undangan}\n*Panitia INFINITY 8 ApotekKU*�';
  const repaired = renderWhatsAppCaption(broken, content, { guest_name: 'Synthetic Guest', invitation_url: 'https://infinity8.apotekku.com/u/synthetic-guest' });
  assert.match(repaired, /📅/u);
  assert.match(repaired, /🕘/u);
  assert.match(repaired, /🕥/u);
  assert.match(repaired, /📍/u);
  assert.match(repaired, /👔/u);
  assert.match(repaired, /🔗/u);
  assert.match(repaired, /❤️$/u);
  assert.doesNotMatch(repaired, /\uFFFD/u);
});

test('WhatsApp caption repairs UTF-8 emoji mojibake from saved administrator templates', () => {
  const broken = '\u00ef\u00bf\u00bd *{tanggal_acara}*\n\u00ef\u00bf\u00bd *Registrasi: {jam_registrasi}*\n*Panitia INFINITY 8 ApotekKU*\u00ef\u00bf\u00bd';
  const repaired = renderWhatsAppCaption(broken, content, { guest_name: 'Synthetic Guest', invitation_url: 'https://infinity8.apotekku.com/u/synthetic-guest' });
  assert.match(repaired, /📅 \*Minggu, 3 Januari 2027\*/u);
  assert.match(repaired, /🕘 \*Registrasi:/u);
  assert.match(repaired, /❤️$/u);
  assert.doesNotMatch(repaired, /\uFFFD|\u00ef\u00bf\u00bd/u);
});

test('expired, inactive and missing invitation URLs never get ready-to-send captions', () => {
  const rows = prepareInvitationRows([
    { guest_id: 'G001', guest_name: 'Aktif', invitation_status: 'created', invitation_url: 'https://infinity8.apotekku.com/u/aktif', expires_at: '2027-01-01T00:00:00Z' },
    { guest_id: 'G002', guest_name: 'Expired', invitation_status: 'created', invitation_url: 'https://infinity8.apotekku.com/u/expired', expires_at: '2026-01-01T00:00:00Z' },
    { guest_id: 'G003', guest_name: 'Void', invitation_status: 'void', invitation_url: '', expires_at: null }
  ], content, Date.parse('2026-12-01T00:00:00Z'));
  assert.equal(rows[0].url_status, 'active');
  assert.ok(rows[0].caption);
  assert.equal(rows[1].url_status, 'expired');
  assert.equal(rows[1].caption, null);
  assert.match(rows[1].warning, /kedaluwarsa/u);
  assert.equal(rows[2].caption, null);
  assert.match(rows[2].warning, /tidak aktif/u);
});

test('CSV uses UTF-8 BOM and protects formula cells; XLSX is text-only and wraps captions', () => {
  const rows = [{ guest_id: 'G001', guest_name: '=2+2', invitation_url: 'https://infinity8.apotekku.com/u/contoh', expires_at: '2027-01-01', url_status: 'active', caption: '=HYPERLINK("https://evil.invalid")', share_url: 'https://wa.me/?text=safe' }];
  const csv = exportCaptionsCsv(rows);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /'=2\+2/u);
  assert.match(csv, /'=HYPERLINK/u);
  const xlsx = exportCaptionsXlsx(rows);
  assert.equal(xlsx.subarray(0, 2).toString(), 'PK');
  const entries = readZipEntries(xlsx);
  assert.match(entries.get('xl/worksheets/sheet1.xml'), /t="inlineStr"/u);
  assert.match(entries.get('xl/worksheets/sheet1.xml'), /s="1"/u);
  assert.match(entries.get('xl/styles.xml'), /wrapText="1"/u);
  assert.match(parseXlsxGuestCsv(xlsx), /=2\+2/u);
});

test('damaged template cannot be saved and the WhatsApp URL decodes exactly to its caption', () => {
  assert.throws(() => validateWhatsAppTemplate('Template rusak \uFFFD {nama_penerima}'), /karakter rusak/u);
  const [row] = prepareInvitationRows([{ guest_id: 'G009', guest_name: 'PT Contoh ❤️', invitation_status: 'created', invitation_url: 'https://infinity8.apotekku.com/u/pt-contoh', expires_at: '2027-01-01T00:00:00Z' }], content, Date.parse('2026-12-01T00:00:00Z'));
  const shareUrl = new URL(row.share_url);
  assert.equal(shareUrl.origin + shareUrl.pathname, 'https://web.whatsapp.com/send');
  assert.equal(shareUrl.searchParams.get('text'), row.caption);
  assert.equal(shareUrl.searchParams.get('phone'), null);
  for (const emoji of ['📅', '🕘', '🕥', '📍', '👔', '📞', '🔗', '❤️']) assert.ok(row.caption.includes(emoji));
  assert.match(row.caption, /Minggu, 3 Januari 2027/u);
  assert.match(row.caption, /10:00 WITA/u);
});
