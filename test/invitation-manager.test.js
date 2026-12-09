'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { MAX_INVITATIONS, exportCsv, nextGuestId, normalizeDistributionPicName, normalizeGuestName, normalizeGuestPhone, parseCsv, previewImport, validateGuestBatch } = require('../lib/invitation-manager-core');
const { createInvitationManagerServer } = require('../lib/invitation-manager-server');
const { issueInvitationV1, validateInvitationToken } = require('../lib/invitations');

const TEST_SECRET = randomBytes(32).toString('hex');
const TEST_NOW = Date.parse('2026-12-02T12:00:00+08:00');
const TEST_BASE_URL = 'https://infinity-8-apotekku-web-production.up.railway.app';

async function withServer(options, callback) {
  const server = createInvitationManagerServer(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    return await callback({ server, origin });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function managerPost(origin, body, headers = {}) {
  return fetch(`${origin}/api/generate`, {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      ...headers
    },
    body: JSON.stringify(body)
  });
}

function requestWithHost(url, host) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { headers: { Host: host } }, (response) => {
      response.resume();
      response.on('end', () => resolve(response));
    });
    request.on('error', reject);
    request.end();
  });
}

test('manager normalizes names visibly and validates empty, control, and overlong names', () => {
  assert.deepEqual(normalizeGuestName('  PT Cafe\u0301  '), { name: 'PT Café', changed: true });
  assert.equal(normalizeGuestName('会社名').name, '会社名');
  assert.throws(() => normalizeGuestName('  '), /wajib diisi/);
  assert.throws(() => normalizeGuestName('Nama\tPerusahaan'), /karakter kontrol/);
  assert.throws(() => normalizeGuestName('界'.repeat(81)), /maksimal 80/);
});

test('manager assigns unique automatic IDs through G150 and blocks invitation 151', () => {
  const ids = Array.from({ length: MAX_INVITATIONS }, (_, index) => `G${String(index + 1).padStart(3, '0')}`);
  assert.equal(nextGuestId(new Set(ids.slice(0, 149))), 'G150');
  assert.throws(() => nextGuestId(new Set(ids)), /Maksimal 150/);
  const guests = validateGuestBatch(ids.map((guestId) => ({ guestId, guestName: 'Penerima' })));
  assert.equal(guests.length, 150);
  assert.throws(() => validateGuestBatch([...ids, { guestId: 'G151', guestName: 'Penerima' }]), /antara 1 dan 150/);
  assert.doesNotThrow(() => validateGuestBatch([
    { guestId: 'G001', guestName: 'Nama Duplikat' },
    { guestId: 'G002', guestName: 'Nama Duplikat' }
  ]));
  assert.throws(() => validateGuestBatch([
    { guestId: 'G001', guestName: 'A' },
    { guestId: 'G001', guestName: 'B' }
  ]), /duplikat/);
});

test('manager imports two-column and one-column CSV with quotes, commas, BOM, CRLF, and Unicode', () => {
  const twoColumn = '\uFEFFguestId,guestName\r\nG021,"PT Sinar, ""Makmur"" — 東京"\r\n\r\n';
  const twoPreview = previewImport(twoColumn);
  assert.deepEqual(twoPreview.map(({ guestId, guestName }) => ({ guestId, guestName })), [
    { guestId: 'G021', guestName: 'PT Sinar, "Makmur" — 東京' }
  ]);
  const oneColumn = 'Nama Perusahaan\nPT Pertama\nCV Kedua\n';
  assert.deepEqual(previewImport(oneColumn).map((item) => item.guestId), ['G001', 'G002']);
  assert.throws(() => previewImport('guestId,guestName\nG001,A\nG001,B'), /duplikat/);
  assert.throws(() => previewImport('guestId,guestName\nG1,\n'), /wajib diisi/);
  assert.throws(() => previewImport('Nama Perusahaan\nNama Baru', Array.from({ length: 150 }, (_, index) => ({ guestId: `G${index}` }))), /melebihi batas/);
  assert.deepEqual(parseCsv('guestId,guestName\nG001,A\n'), [['guestId', 'guestName'], ['G001', 'A']]);
});

test('manager accepts common company and phone headers and normalizes recipient WhatsApp numbers', () => {
  for (const value of ['081234567890', '81234567890', '6281234567890', '+6281234567890', '0812-3456-7890', '(0812) 3456 7890']) assert.equal(normalizeGuestPhone(value), '6281234567890');
  assert.equal(normalizeGuestPhone('0813 1234-5678'), '6281312345678');
  assert.equal(normalizeGuestPhone('+62 (813) 1234 5678'), '6281312345678');
  assert.equal(normalizeGuestPhone(''), '');
  assert.throws(() => normalizeGuestPhone('08-ABC'), /tidak valid/u);
  assert.throws(() => normalizeGuestPhone('006281234567890'), /tidak valid/u);
  assert.equal(normalizeGuestPhone('+1 (415) 555-2671'), '14155552671');
  const imported = previewImport('Nama Tamu/Perusahaan,No Telp\r\nRatih Dyantari,0813-1234-5678\r\nPT ApotekKU,6281234567890');
  assert.deepEqual(imported.map(({ guestName, guestId, phoneNumber }) => ({ guestName, guestId, phoneNumber })), [
    { guestId: 'G001', guestName: 'Ratih Dyantari', phoneNumber: '6281312345678' },
    { guestId: 'G002', guestName: 'PT ApotekKU', phoneNumber: '6281234567890' }
  ]);
  const distribution = previewImport('Nama Perusahaan,PIC,No Telp\r\nPT Contoh,Anisa,0813-1234-5678');
  assert.deepEqual({ guestName: distribution[0].guestName, distributionPic: distribution[0].distributionPic, phoneNumber: distribution[0].phoneNumber }, {
    guestName: 'PT Contoh', distributionPic: 'Anisa', phoneNumber: '6281312345678'
  });
  assert.equal(previewImport('Nama Penerima,No Telepon\nPT Lama,081312345678')[0].distributionPic, '');
  assert.throws(() => previewImport('Nama Perusahaan,PIC,No Telp\nPT Contoh,Anisa\u0007,081312345678'), /PIC/u);
});

test('distribution template import accepts 150 companies while keeping PIC separate from invitee name', () => {
  const source = ['Nama Perusahaan,PIC,No Telp', ...Array.from({ length: 150 }, (_, index) => `PT Perusahaan ${index + 1},PIC ${index % 5 + 1},081312345678`)].join('\n');
  const preview = previewImport(source);
  assert.equal(preview.length, 150);
  assert.equal(new Set(preview.map((row) => row.guestId)).size, 150);
  assert.equal(preview[0].guestName, 'PT Perusahaan 1');
  assert.equal(preview[0].distributionPic, 'PIC 1');
  const invites = validateGuestBatch(preview);
  assert.equal(invites[0].guestName, 'PT Perusahaan 1');
  assert.equal(invites[0].distributionPic, 'PIC 1');
  assert.equal(Object.hasOwn(invites[0], 'guestName'), true);
});

test('distribution PIC names normalize Unicode and whitespace without case-sensitive duplicates', () => {
  const variants = ['Geni', ' geni ', 'GENI', 'Geni   '].map(normalizeDistributionPicName);
  assert.equal(new Set(variants.map((item) => item.normalizedName)).size, 1);
  assert.equal(variants[0].name, 'Geni');
  const mixed = previewImport('Nama Perusahaan,PIC,No Telp\nPT Satu,Geni,081312345678\nPT Dua,GENI,081312345679\nPT Tiga,,081312345670');
  assert.deepEqual(mixed.map((item) => item.distributionPic), ['Geni', 'GENI', '']);
  assert.equal(validateGuestBatch(mixed)[2].distributionPic, '');
  assert.throws(() => normalizeDistributionPicName('  '), /wajib diisi/u);
});

test('CSV export preserves Unicode, quotes fields, and neutralizes formula-like cells', () => {
  const csv = exportCsv([
    { guestId: 'G001', guestName: '=HYPERLINK("x")', invitationUrl: 'https://example.test/#/undangan/token', status: 'Token dibuat' },
    { guestId: 'G002', guestName: '会社, "青葉"', invitationUrl: '', status: 'Menunggu token' }
  ]);
  assert.match(csv, /^\uFEFF"guestId","guestName","phoneNumber","invitationUrl","status","expiresAt","urlStatus"/u);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/u);
  assert.match(csv, /会社, ""青葉""/u);
  assert.match(csv, /invitationUrl/);
});

test('manager reports unavailable configuration without returning any secret and rejects generation', async () => {
  await withServer({ secret: '', publicBaseUrl: TEST_BASE_URL, now: () => TEST_NOW }, async ({ origin }) => {
    const page = await fetch(origin);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/u);
    assert.match(await page.text(), /Undangan &amp; URL/u);
    const coreScript = await fetch(`${origin}/manager-core.js`);
    assert.equal(coreScript.status, 200);
    assert.match(await coreScript.text(), /normalizeGuestName/u);
    const statusResponse = await fetch(`${origin}/api/status`);
    const status = await statusResponse.json();
    assert.equal(status.canGenerate, false);
    assert.equal(status.secretConfigured, false);
    assert.equal('secret' in status, false);
    const response = await managerPost(origin, { guests: [{ guestId: 'G001', guestName: 'PT Contoh' }] });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'Konfigurasi secret atau URL publik belum tersedia.' });
  });
});

test('manager creates 150 unique opaque invitation URLs, validates them, and blocks the 151st', async () => {
  await withServer({ secret: TEST_SECRET, publicBaseUrl: TEST_BASE_URL, now: () => TEST_NOW }, async ({ origin }) => {
    const status = await (await fetch(`${origin}/api/status`)).json();
    assert.equal(status.canGenerate, true);
    const guests = Array.from({ length: 150 }, (_, index) => ({
      guestId: `G${String(index + 1).padStart(3, '0')}`,
      guestName: index === 0 ? '<b>株式会社 青葉</b>' : 'Perusahaan Sama'
    }));
    const response = await managerPost(origin, { guests });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const created = (await response.json()).invitations;
    assert.equal(created.length, 150);
    assert.equal(new Set(created.map((item) => item.invitationUrl)).size, 150);
    for (const item of created) {
      assert.match(item.invitationUrl, /^https:\/\/[^/]+\/#\/undangan\/v2\./u);
      assert.equal(item.invitationUrl.includes(item.guestName), false);
      const token = item.invitationUrl.split('/').at(-1);
      const resolved = validateInvitationToken(token, TEST_SECRET, TEST_NOW);
      assert.deepEqual(resolved, { valid: true, guest: { name: item.guestName } });
    }
    const lengthPairs = created.map((item, index) => ({
      v1: `${TEST_BASE_URL}/#/undangan/${issueInvitationV1(guests[index], TEST_SECRET, TEST_NOW)}`.length,
      v2: item.invitationUrl.length
    }));
    const summarize = (values) => {
      const sorted = [...values].sort((a, b) => a - b);
      return {
        average: values.reduce((sum, value) => sum + value, 0) / values.length,
        median: sorted[Math.floor(sorted.length / 2)],
        maximum: sorted.at(-1)
      };
    };
    const v1Stats = summarize(lengthPairs.map((pair) => pair.v1));
    const v2Stats = summarize(lengthPairs.map((pair) => pair.v2));
    assert.ok(lengthPairs.every((pair) => pair.v2 < pair.v1));
    assert.ok(v2Stats.average < v1Stats.average);
    assert.ok(v2Stats.median < v1Stats.median);
    assert.ok(v2Stats.maximum < v1Stats.maximum);
    const overLimit = await managerPost(origin, { guests: [...guests, { guestId: 'G151', guestName: 'Nama 151' }] });
    assert.equal(overLimit.status, 400);
    const duplicate = await managerPost(origin, { guests: [guests[0], guests[0]] });
    assert.equal(duplicate.status, 400);
    const emptyName = await managerPost(origin, { guests: [{ guestId: 'G999', guestName: '  ' }] });
    assert.equal(emptyName.status, 400);
  });
});

test('manager enforces loopback Host and same-origin POST protections', async () => {
  await withServer({ secret: TEST_SECRET, publicBaseUrl: TEST_BASE_URL, now: () => TEST_NOW }, async ({ origin }) => {
    const wrongHost = await requestWithHost(`${origin}/api/status`, `localhost:${new URL(origin).port}`);
    assert.equal(wrongHost.statusCode, 403);
    const wrongOrigin = await managerPost(origin, { guests: [{ guestId: 'G001', guestName: 'A' }] }, { Origin: 'https://attacker.example' });
    assert.equal(wrongOrigin.status, 403);
  });
});

test('manager frontend keeps names and tokens only in memory and copies the selected row URL', async () => {
  const source = await fs.readFile(require.resolve('../manager/manager.js'), 'utf8');
  const dashboardSource = await fs.readFile(require.resolve('../manager/dashboard.js'), 'utf8');
  const html = await fs.readFile(require.resolve('../manager/index.html'), 'utf8');
  const styles = await fs.readFile(require.resolve('../manager/manager.css'), 'utf8');
  const serverSource = await fs.readFile(require.resolve('../scripts/invitation-manager-server.js'), 'utf8');
  const apiSource = await fs.readFile(require.resolve('../lib/invitation-manager-server.js'), 'utf8');
  const eventAdminApiSource = await fs.readFile(require.resolve('../lib/event-admin-api.js'), 'utf8');
  assert.match(source, /copyUrl\(item\)/u);
  assert.match(source, /markDistributionActivity\(item, 'copy_caption'\)/u);
  assert.match(source, /manager-caption-preview/u);
  assert.match(source, /distribution\/status/u);
  assert.match(source, /infinity8-whatsapp/u);
  assert.match(source, /navigator\.clipboard\.writeText\(value\)/u);
  assert.match(source, /textContent\s*=/u);
  assert.doesNotMatch(source, /localStorage|sessionStorage|innerHTML|INVITATION_TOKEN_SECRET/u);
  assert.doesNotMatch(html, /INVITATION_TOKEN_SECRET|localStorage|sessionStorage/u);
  assert.match(html, /id="download-import-template"[^>]*>Unduh Template CSV/u);
  assert.match(html, /Gunakan Nama Perusahaan, PIC distribusi internal, dan No Telp/u);
  assert.match(html, /id="single-pic" name="distributionPic"/u);
  assert.match(html, /id="bulk-pic" name="distributionPic"/u);
  assert.match(html, /Belum Ditugaskan/u);
  assert.match(html, /Tambah PIC Baru/u);
  assert.match(source, /distributionPics = Array\.isArray\(distribution\.pics\)/u);
  assert.match(source, /distributionPic: assignment\.pic/u);
  assert.match(source, /distributionPic: distributionPic \|\| ''/u);
  assert.match(dashboardSource, /const mutating = !\['GET', 'HEAD'\]\.includes\(method\)/u);
  assert.match(dashboardSource, /mutating \? \{ 'X-CSRF-Token': csrfToken \} : \{\}/u);
  assert.match(dashboardSource, /method: 'DELETE', body: '\{\}'/u);
  assert.match(dashboardSource, /renderAdminCountdown\(stats\.event\)/u);
  assert.doesNotMatch(dashboardSource, /registry-import-(?:file|confirm|preview|status)/u);
  assert.match(html, /<div id="dashboard-overview"[^>]*>/u);
  assert.doesNotMatch(html.match(/<div id="dashboard-overview"[^>]*>/u)?.[0] || '', /\bhidden\b/u);
  assert.match(html, /<div id="dashboard-invitations" hidden>/u);
  assert.match(html, /id="dashboard-status" role="status"/u);
  assert.match(html, /id="dashboard-retry"[^>]*hidden/u);
  assert.doesNotMatch(html, /Export Center|>Tambah penerima<\/button>/u);
  assert.match(html, /data-admin-view="exports"/u);
  assert.match(html, /id="single-title">Tambah penerima/u);
  assert.doesNotMatch(html, /id="distribution-pic-assign"|id="distribution-assign-selected"/u);
  assert.match(html, /id="distribution-pic-filter"[\s\S]*?value="unassigned">Belum Ditugaskan/u);
  assert.match(html, /id="distribution-next-send"/u);
  assert.match(html, /data-distribution-export="csv"/u);
  assert.match(html, /data-distribution-export="xlsx"/u);
  assert.doesNotMatch(dashboardSource, /distribution-pic-assign|distribution-assign-selected|selectedDistributionIds/u);
  assert.match(eventAdminApiSource, /pathname === '\/api\/admin\/distribution\/assign'/u);
  assert.match(styles, /admin-checkpoint-radar-wave 2\.2s cubic-bezier\(0\.2, 0\.65, 0\.4, 1\) infinite/u);
  assert.match(styles, /animation-delay:1\.1s/u);
  assert.match(styles, /scale\(0\.95\)/u);
  assert.match(styles, /scale\(2\.8\)/u);
  assert.match(styles, /z-index:1;box-sizing:border-box;border:2px solid var\(--red\);background:transparent/u);
  assert.match(styles, /admin-checkpoints,\.checkpoint-timeline,\.checkpoint-item\{overflow:visible\}/u);
  assert.match(styles, /prefers-reduced-motion:reduce\)\{\.checkpoint-current \.checkpoint-marker::before/u);
  assert.match(dashboardSource, /witaDateKey\(\) !== renderedCheckpointDate\) renderAdminCheckpoints\(\)/u);
  assert.match(dashboardSource, /renderAdminCheckpoints\(\);\s*updateAdminCountdownClock\(\);\s*show\('overview'\);/u);
  assert.match(dashboardSource, /window\.addEventListener\('manager-authenticated'/u);
  assert.match(dashboardSource, /\$\('#dashboard-retry'\)\.addEventListener\('click'/u);
  assert.match(dashboardSource, /Keputusan Final Peserta Eksternal/u);
  assert.match(dashboardSource, /Evaluasi Penambahan Peserta InsanKU/u);
  assert.match(dashboardSource, /copyDistributionUrl\(guest, \$\('#distribution-status'\)\)/u);
  assert.match(dashboardSource, /actionButton\('Salin Caption', copyDistributionCaption/u);
  assert.match(dashboardSource, /markDistributionActivity\(item, 'copy_caption'/u);
  assert.match(dashboardSource, /markDistributionActivity\(\{ id: selectedCaption\.id, guest_name: selectedCaption\.guest_name \}, 'copy_caption'/u);
  assert.match(dashboardSource, /infinity8-whatsapp/u);
  assert.match(dashboardSource, /await shareDistribution\(next\)/u);
  assert.match(dashboardSource, /'whatsapp_open'/u);
  assert.match(dashboardSource, /'copy_url'/u);
  assert.match(styles, /\.checkpoint-current/u);
  assert.match(source, /saveButton\.disabled = true/u);
  assert.match(source, /finally \{ saveButton\.disabled = false/u);
  assert.match(html, /class="single-field single-name-field"/u);
  assert.match(html, /id="single-new-pic-wrap" class="pic-create-row"/u);
  assert.match(styles, /\.single-form\{display:grid;gap:15px\}/u);
  assert.match(styles, /\.pic-create-row:not\(\[hidden\]\)\{display:grid/u);
  assert.match(styles, /@media\(max-width:760px\)\{\.single-form\{gap:13px\}/u);
  assert.match(html, /class="import-file-row"/u);
  assert.match(html, /class="slug-option"/u);
  assert.match(source, /button button-secondary table-action row-button/u);
  assert.match(source, /await createUrlsFor\(\[addedItem\]/u);
  assert.match(source, /await createUrlsFor\(added,/u);
  assert.match(source, /method: 'DELETE'/u);
  assert.match(source, /api\/admin\/distribution-template\?format=\$\{format\}/u);
  assert.match(html, /id="download-import-template-xlsx"/u);
  assert.doesNotMatch(apiSource, /writeFile|appendFile|localStorage|sessionStorage|sqlite|mongodb|mysql|postgres/iu);
  assert.match(serverSource, /server\.listen\(port, '127\.0\.0\.1'/u);
  assert.doesNotMatch(serverSource, /0\.0\.0\.0/u);
});
