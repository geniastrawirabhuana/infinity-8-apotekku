'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateWebsiteContent } = require('../lib/website-content');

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
