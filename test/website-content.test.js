'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { googleDrivePreviewUrl, validateWebsiteContent } = require('../lib/website-content');
const { normalizeGoogleDriveVideoUrl } = require('../lib/invitation-manager-core');

function content(overrides = {}) {
  return {
    event: { name: 'UAT Lokal', theme: 'Simulasi', tagline: 'Demo', description: '', date: '2026-12-04', registrationTime: '17:00', startTime: '17:00', endTime: '18:00', countdownTarget: '2026-12-04T17:00:00+08:00', visible: true },
    rundown: [{ id: 'agenda-1', start: '17:00', end: '17:10', title: 'Agenda simulasi', description: '', icon: '', visible: true }],
    location: { venue: 'Aston Denpasar Hotel & Convention Center', address: 'Denpasar, Bali', mapsUrl: 'https://www.google.com/maps/dir/?api=1&destination=Aston%20Denpasar', mapsEmbedUrl: 'https://www.google.com/maps/embed?pb=example', active: true },
    contact: { name: 'UAT', whatsapp: '081234567890', message: 'Demo lokal', active: true },
    gallery: [],
    cover: { logo: 'assets/brand/infinity/01_Logo_Vertikal/Infinity_vertikal_merah.svg', theme: 'Simulasi', tagline: 'Demo', logoVisible: true },
    footer: { contact: 'UAT', instagram: '', website: '', links: [] },
    rundownOverride: { mode: 'automatic', agendaId: '', status: '' },
    ...overrides
  };
}

test('WO-052 accepts the reviewed ApotekKU PNG logo and normalizes an Indonesian WhatsApp number', () => {
  const result = validateWebsiteContent(content({ cover: { logo: 'assets/logo/logo.png', logoVisible: true }, contact: { name: 'UAT', whatsapp: '+62 (812) 3456-7890', message: 'Demo', active: true } }));
  assert.equal(result.cover.logo, 'assets/logo/logo.png');
  assert.equal(result.contact.whatsapp, '6281234567890');
});

test('WO-052 rejects untrusted map hosts and hides incomplete location/contact when inactive', () => {
  assert.throws(() => validateWebsiteContent(content({ location: { venue: 'Test', address: 'Test', mapsUrl: 'https://attacker.example/maps/dir/?api=1', mapsEmbedUrl: '', active: true } })), /Host URL konten tidak diizinkan/u);
  const result = validateWebsiteContent(content({ location: { venue: '', address: '', mapsUrl: '', mapsEmbedUrl: '', active: false }, contact: { name: '', whatsapp: '', message: '', active: false } }));
  assert.equal(result.location.active, false);
  assert.equal(result.contact.active, false);
});

test('WO-052 rundown override must identify a visible published agenda and valid state', () => {
  const result = validateWebsiteContent(content({ rundownOverride: { mode: 'agenda', agendaId: 'agenda-1', status: 'live' } }));
  assert.deepEqual(result.rundownOverride, { mode: 'agenda', agendaId: 'agenda-1', status: 'live' });
  assert.throws(() => validateWebsiteContent(content({ rundownOverride: { mode: 'agenda', agendaId: 'missing', status: 'live' } })), /Override rundown/u);
  assert.throws(() => validateWebsiteContent(content({ rundownOverride: { mode: 'agenda', agendaId: 'agenda-1', status: 'paused' } })), /Override rundown/u);
});

test('WO-052 rejects overlapping published agenda and invalid directions URL', () => {
  assert.throws(() => validateWebsiteContent(content({ rundown: [
    { id: 'a', start: '17:00', end: '17:20', title: 'A', visible: true },
    { id: 'b', start: '17:15', end: '17:30', title: 'B', visible: true }
  ] })), /bertumpuk/u);
  assert.throws(() => validateWebsiteContent(content({ location: { venue: 'Test', address: 'Test', mapsUrl: 'https://www.google.com/maps/place/Aston', mapsEmbedUrl: '', active: true } })), /Petunjuk Arah/u);
});

test('WO-060 normalizes supported Google Drive sharing links and preserves a safe resource key', () => {
  const id1 = '14okXvmq-QiOwX-byezu4Oqp_KwMfkycn';
  const id2 = 'abCDefGhijkLMN_op-1234567890';
  const expected1 = `https://drive.google.com/file/d/${id1}/preview?resourcekey=0-safe_Key`;
  assert.equal(googleDrivePreviewUrl(`https://drive.google.com/file/d/${id1}/view?usp=drivesdk&resourcekey=0-safe_Key`), expected1);
  assert.equal(googleDrivePreviewUrl(`https://drive.google.com/file/d/${id1}/preview`), `https://drive.google.com/file/d/${id1}/preview`);
  assert.equal(googleDrivePreviewUrl(`https://drive.google.com/open?id=${id2}&usp=sharing`), `https://drive.google.com/file/d/${id2}/preview`);
  assert.equal(normalizeGoogleDriveVideoUrl(`https://drive.google.com/open?id=${id2}`), `https://drive.google.com/file/d/${id2}/preview`);
  const saved = validateWebsiteContent(content({ gallery: [
    { title: 'Satu', description: '', videoUrl: `https://drive.google.com/file/d/${id1}/view?resourcekey=0-safe_Key`, visible: true },
    { title: 'Dua', description: '', videoUrl: `https://drive.google.com/open?id=${id2}`, visible: true }
  ] }));
  assert.deepEqual(saved.gallery.map((item) => item.videoUrl), [expected1, `https://drive.google.com/file/d/${id2}/preview`]);
});

test('WO-060 rejects unsafe and malformed Google Drive player URLs', () => {
  const invalid = [
    'http://drive.google.com/file/d/14okXvmq-QiOwX-byezu4Oqp_KwMfkycn/view',
    'https://drive.google.com.evil.example/file/d/14okXvmq-QiOwX-byezu4Oqp_KwMfkycn/view',
    'https://drive.google.com/open?id=bad',
    'https://drive.google.com/file/d/14okXvmq-QiOwX-byezu4Oqp_KwMfkycn/edit'
  ];
  for (const url of invalid) {
    assert.equal(normalizeGoogleDriveVideoUrl(url), '');
    assert.throws(() => validateWebsiteContent(content({ gallery: [{ title: 'Invalid', description: '', videoUrl: url, visible: true }] })));
  }
});

test('WO-064 persists only supported gallery orientation settings and defaults older content to auto', () => {
  const valid = validateWebsiteContent(content({ gallery: [
    { title: 'Portrait', description: '', videoUrl: 'https://drive.google.com/file/d/14okXvmq-QiOwX-byezu4Oqp_KwMfkycn/view', orientation: 'portrait', visible: true },
    { title: 'Auto', description: '', videoUrl: 'https://drive.google.com/file/d/abCDefGhijkLMN_op-1234567890/view', visible: true }
  ] }));
  assert.deepEqual(valid.gallery.map((item) => item.orientation), ['portrait', undefined]);
  assert.throws(() => validateWebsiteContent(content({ gallery: [
    { title: 'Invalid', description: '', videoUrl: 'https://drive.google.com/file/d/14okXvmq-QiOwX-byezu4Oqp_KwMfkycn/view', orientation: 'square', visible: true }
  ] })), /Orientasi video/u);
});
