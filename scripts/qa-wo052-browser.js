'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Pool } = require('pg');

const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const port = 9237;
const profile = path.join(process.cwd(), '.wo052-qa-profile');
const output = path.join(process.cwd(), 'wo052-qa');
fs.mkdirSync(output, { recursive: true });
const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-sandbox', '--remote-allow-origins=*', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let socket;
let serial = 0;
const pending = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function connect() {
  let tab;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((item) => item.type === 'page'); if (tab) break; } catch { /* browser starting */ }
    await sleep(200);
  }
  if (!tab) throw new Error('Chrome DevTools endpoint unavailable.');
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id); pending.delete(message.id);
    message.error ? reject(new Error(message.error.message)) : resolve(message.result);
  });
}
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++serial; pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function inspect(label) {
  const result = await call('Runtime.evaluate', { expression: `JSON.stringify({name:document.querySelector('#cover-guest-name')?.textContent,logo:document.querySelector('#cover-apotekku-logo')?.complete,sections:[...document.querySelectorAll('main>section')].map(x=>[x.id,!x.hidden]),gallery:document.querySelectorAll('#video-grid .video-card').length,agenda:document.querySelectorAll('#rundown-timeline .timeline-item').length,countdown:[...document.querySelectorAll('#countdown-days,#countdown-hours,#countdown-minutes,#countdown-seconds')].map(x=>x.textContent),footer:document.querySelector('.site-footer').getBoundingClientRect().height,directions:document.querySelector('#location-directions')?.href,directionsEnabled:!document.querySelector('#location-directions')?.hidden,rsvpEnabled:!document.querySelector('#rsvp-submit')?.disabled,rsvpNameEditable:!document.querySelector('#rsvp-name')?.readOnly,guestCount:document.querySelectorAll('[name="guestCount"]').length,overflow:document.documentElement.scrollWidth>innerWidth})`, returnByValue: true });
  process.stdout.write(`${label}: ${result.result.value}\n`);
}
async function screenshot(name, full = false) {
  const params = { format: 'png', captureBeyondViewport: full };
  if (full) {
    const { contentSize } = await call('Page.getLayoutMetrics');
    params.clip = { x: 0, y: 0, width: Math.min(contentSize.width, 1440), height: Math.min(contentSize.height, 16000), scale: 1 };
  }
  const result = await call('Page.captureScreenshot', params);
  fs.writeFileSync(path.join(output, name), Buffer.from(result.data, 'base64'));
}
async function navigate(url) {
  await call('Page.navigate', { url }); await sleep(1800);
}
async function revealPage() {
  const result = await call('Runtime.evaluate', { expression: 'document.documentElement.scrollHeight', returnByValue: true });
  for (let y = 0; y < result.result.value; y += 580) {
    await call('Runtime.evaluate', { expression: `window.scrollTo({top:${y},behavior:'instant'})` });
    await sleep(35);
  }
  await sleep(700);
  await call('Runtime.evaluate', { expression: "window.scrollTo({top:0,behavior:'instant'})" });
  await sleep(100);
}
async function main() {
  try {
    const databaseUrl = new URL(process.env.DATABASE_URL || '');
    if (databaseUrl.hostname !== '127.0.0.1' || databaseUrl.port !== '55433') throw new Error('Local database only.');
    databaseUrl.pathname = '/infinity8_wo052_demo';
    const pool = new Pool({ connectionString: databaseUrl.toString() });
    let guests;
    try {
      guests = (await pool.query("SELECT g.guest_id, s.code FROM guests g JOIN invitation_short_links s ON s.guest_ref = g.id WHERE g.guest_id IN ('DEMO052-A','DEMO052-B','DEMO052-C') ORDER BY g.guest_id")).rows;
    } finally { await pool.end(); }
    if (guests.length !== 3) throw new Error('The three synthetic short URLs are not seeded.');
    await connect(); await call('Page.enable'); await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await navigate('http://127.0.0.1:3001/'); await inspect('desktop-cover'); await screenshot('opening-desktop.png');
    await call('Runtime.evaluate', { expression: "document.querySelector('#open-invitation').click()" }); await sleep(850);
    await inspect('desktop-open'); await revealPage(); await screenshot('full-desktop.png', true);
    await call('Runtime.evaluate', { expression: "window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'})" }); await sleep(650); await screenshot('footer-desktop.png');
    const published = await (await fetch('http://127.0.0.1:3001/api/website-content')).json();
    const first = published.content?.rundown?.[0];
    if (first) {
      await navigate(`http://127.0.0.1:3001/?simulateWita=${published.content.event.date}T${first.start}:30`);
      const live = await call('Runtime.evaluate', { expression: `JSON.stringify({live:document.querySelectorAll('#rundown-timeline .is-live').length,progress:document.querySelector('#rundown-timeline .is-live .timeline-progress-fill')?.style.width})`, returnByValue: true });
      process.stdout.write(`local-live-simulation: ${live.result.value}\n`);
      await call('Runtime.evaluate', { expression: "document.querySelector('#open-invitation').click()" }); await sleep(850); await revealPage(); await screenshot('simulated-live-rundown.png', true);
    }
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await navigate('http://127.0.0.1:3001/'); await inspect('mobile-cover'); await screenshot('opening-mobile.png');
    await call('Runtime.evaluate', { expression: "document.querySelector('#open-invitation').click()" }); await sleep(850);
    await revealPage(); await screenshot('full-mobile.png', true);
    await call('Runtime.evaluate', { expression: "window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'})" }); await sleep(650); await screenshot('footer-mobile.png');
    for (const [width, height] of [[320,640],[430,932],[768,1024],[1024,768],[1440,900]]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 });
      await sleep(80);
      const responsive = await call('Runtime.evaluate', { expression: `JSON.stringify({width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth,gallery:document.querySelectorAll('#video-grid .video-card').length,agenda:document.querySelectorAll('#rundown-timeline .timeline-item').length})`, returnByValue: true });
      process.stdout.write(`responsive-${width}: ${responsive.result.value}\n`);
    }
    for (const guest of guests) {
      await navigate(`http://127.0.0.1:3001/u/${guest.code}`); await inspect(`personal-${guest.guest_id}`);
    }
    if (process.env.INVITATION_TOKEN_SECRET) {
      const { issueInvitationV1 } = require('../lib/invitations');
      const legacy = issueInvitationV1({ guestId: 'DEMO-LEGACY', guestName: 'UAT Legacy Tamu' }, process.env.INVITATION_TOKEN_SECRET);
      await navigate(`http://127.0.0.1:3001/#/undangan/${legacy}`);
      await inspect('legacy-token');
    }
    const passwordFile = path.join(process.cwd(), 'data', 'wo044-test-admin-password.txt');
    if (fs.existsSync(passwordFile) && process.env.INVITATION_MANAGER_USERNAME) {
      await call('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
      await navigate('http://127.0.0.1:4179/');
      const username = JSON.stringify(process.env.INVITATION_MANAGER_USERNAME);
      const password = JSON.stringify(fs.readFileSync(passwordFile, 'utf8').trim());
      await call('Runtime.evaluate', { expression: `document.querySelector('#login-username').value=${username};document.querySelector('#login-password').value=${password};document.querySelector('#login-form').requestSubmit()` });
      await sleep(1200);
      await call('Runtime.evaluate', { expression: "document.querySelector('[data-admin-view=\"website-content\"]').click()" });
      await sleep(500);
      const admin = await call('Runtime.evaluate', { expression: `JSON.stringify({loggedIn:!document.querySelector('#manager-content').hidden,menu:!document.querySelector('#dashboard-website-content').hidden,agenda:document.querySelectorAll('#website-rundown-editor .content-editor-row').length,gallery:document.querySelectorAll('#website-gallery-editor .content-editor-row').length,error:document.querySelector('#login-error').textContent})`, returnByValue: true });
      process.stdout.write(`admin-content: ${admin.result.value}\n`);
      await screenshot('admin-website-settings.png');
      await call('Runtime.evaluate', { expression: "document.querySelector('#website-content-preview').click()" });
      await sleep(350);
      const preview = await call('Runtime.evaluate', { expression: `JSON.stringify({open:document.querySelector('#website-content-preview-dialog').open,agenda:document.querySelectorAll('[data-preview-rundown] li').length,logo:document.querySelector('[data-preview-logo]').getAttribute('src')})`, returnByValue: true });
      process.stdout.write(`admin-preview: ${preview.result.value}\n`);
      await screenshot('admin-draft-preview.png');
    }
  } finally { socket?.close(); child.kill(); }
}
main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
