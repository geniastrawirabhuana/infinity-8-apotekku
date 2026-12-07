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
  assert.ok(html.indexOf('id="cover-apotekku-logo"') < html.indexOf('class="cover-logo"'));
  assert.match(html, /href="\/styles\.css\?/u);
  assert.match(html, /src="\/app\.js\?/u);
  assert.match(html, /id="location-directions" href="https:\/\/www\.google\.com\/maps\/dir\//u);
  assert.match(app, /renderApprovedAgendaFallback\(\)/u);
  assert.doesNotMatch(app, /timeline-progress|timeline-state|rundown-live-note|Sedang Berlangsung|Akan Datang/u);
  const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  assert.match(css, /animation: rundown-pulse 1\.6s/u);
  assert.match(css, /prefers-reduced-motion: reduce/u);
  assert.doesNotMatch(css, /\.timeline-item\.is-live \.timeline-card/u);
  assert.match(app, /2026-12-30T00:00:00\+08:00/u);
  assert.match(html, /class="site-footer"/u);
  assert.match(html, /id="site-nav"/u);
});

test('WO-060 loads allowlisted Google Drive playback on demand and clears the iframe on modal close', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(html, /id="video-modal-frame"[^>]*allowfullscreen[^>]*hidden/u);
  assert.doesNotMatch(html, /id="video-modal-frame"[^>]*\ssrc=/u);
  assert.match(html, /id="video-modal-loading"/u);
  assert.match(app, /videoModalFrame\.src = drivePreviewUrl/u);
  assert.match(app, /videoModalFrame\.removeAttribute\('src'\)/u);
  assert.match(app, /videoLoadTimer = window\.setTimeout/u);
  assert.match(app, /\}, 12_000\)/u);
  const styles = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  assert.match(styles, /#video-modal-frame\[hidden\][\s\S]{0,40}\{\s*display:\s*none/u);
  assert.match(server, /frame-src https:\/\/www\.google\.com https:\/\/drive\.google\.com/u);
  const manager = fs.readFileSync(path.join(root, 'lib/invitation-manager-public-server.js'), 'utf8');
  assert.match(manager, /frame-src https:\/\/drive\.google\.com/u);
  const adminHtml = fs.readFileSync(path.join(root, 'manager/index.html'), 'utf8');
  const dashboard = fs.readFileSync(path.join(root, 'manager/dashboard.js'), 'utf8');
  assert.match(adminHtml, /URL sharing Google Drive didukung/u);
  assert.match(adminHtml, /id="gallery-preview-frame"[^>]*hidden/u);
  assert.doesNotMatch(adminHtml, /id="gallery-preview-frame"[^>]*\ssrc=/u);
  assert.match(dashboard, /normalizeGoogleDriveVideoUrl\(item\.videoUrl\)/u);
  assert.match(dashboard, /frame\.removeAttribute\('src'\)/u);
  assert.match(dashboard, /galleryPreviewTimer = window\.setTimeout/u);
  assert.match(adminHtml, /manager\.js\?v=wo0\d{2}-[a-z0-9-]+/u);
});

test('WO-063 adapts the mobile video player shape to portrait or landscape source media', () => {
  const root = path.join(__dirname, '..');
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(app, /function googleDriveThumbnailUrl\(previewUrl\)/u);
  assert.match(app, /image\.naturalHeight > image\.naturalWidth \* 1\.12 \? 'portrait' : 'landscape'/u);
  assert.match(app, /videoModal\.dataset\.videoOrientation = orientation/u);
  assert.match(app, /videoModalFrame\.src = drivePreviewUrl/u);
  assert.match(styles, /#video-modal\[data-video-orientation="portrait"\] #video-modal-frame[\s\S]{0,100}aspect-ratio: 9 \/ 16/u);
  assert.match(styles, /calc\(\(90svh - 190px\) \* 0\.5625\)/u);
  assert.match(html, /styles\.css\?v=wo067-final-live-rundown-1/u);
  assert.match(html, /lib\/rundown-state\.js\?v=wo067-rundown-state-1/u);
  assert.match(html, /app\.js\?v=wo067-final-live-rundown-1/u);
});

test('WO-067 keeps the simulation panel development-only and applies the approved live pulse styles', () => {
  const root = path.join(__dirname, '..');
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  assert.match(server, /process\.env\.NODE_ENV === 'development'.*data-development-preview="true"/u);
  assert.match(app, /document\.documentElement\.dataset\.developmentPreview !== 'true'/u);
  assert.match(app, /window\.resolveRundownStates\(rundown, rundownOverride, event\.date/u);
  assert.match(app, /setInterval\(updateRundownState, 1_000\)/u);
  assert.match(styles, /\.timeline-item\.is-live \.timeline-point\s*\{\s*animation: rundown-pulse 1\.6s ease-in-out infinite/u);
  assert.match(styles, /50% \{ opacity: \.55; \}/u);
  assert.match(styles, /prefers-reduced-motion: reduce/u);
  assert.doesNotMatch(styles, /\.timeline-item\.is-completed \.timeline-point\s*\{[^}]*animation:/u);
});
