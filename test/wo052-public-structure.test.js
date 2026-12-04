'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('WO-052 preserves the approved invitation shell and three gallery cards', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  for (const id of ['cover', 'undangan', 'informasi', 'galeri', 'charity', 'rundown', 'lokasi', 'rsvp']) {
    assert.match(html, new RegExp(`id="${id}"`, 'u'));
  }
  assert.equal((html.match(/class="video-card"/gu) || []).length, 3);
  assert.match(html, /class="cover-logo"/u);
  assert.match(html, /id="cover-apotekku-logo" src="\/assets\/logo\/logo\.png"/u);
  assert.match(html, /href="\/styles\.css\?/u);
  assert.match(html, /src="\/app\.js\?/u);
  assert.match(html, /id="location-directions" href="https:\/\/www\.google\.com\/maps\/dir\//u);
  assert.match(app, /renderApprovedAgendaFallback\(\)/u);
  assert.match(app, /2026-12-30T00:00:00\+08:00/u);
  assert.match(html, /class="site-footer"/u);
  assert.match(html, /id="site-nav"/u);
});
