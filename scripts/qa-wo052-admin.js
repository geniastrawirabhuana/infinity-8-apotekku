'use strict';
const fs = require('node:fs');
const path = require('node:path');
const origin = 'http://127.0.0.1:4179';
async function main() {
  const db = new URL(process.env.DATABASE_URL || '');
  if (db.hostname !== '127.0.0.1' || db.port !== '55433') throw new Error('Local database only.');
  const password = fs.readFileSync(path.join(__dirname, '..', 'data', 'wo044-test-admin-password.txt'), 'utf8').trim();
  const login = await fetch(`${origin}/api/auth/login`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: process.env.INVITATION_MANAGER_USERNAME, password }) });
  if (!login.ok) throw new Error(`Local administrator login failed: ${login.status}`);
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  const { csrfToken } = await login.json();
  if (!cookie || !csrfToken) throw new Error('Local administrator session unavailable.');
  const request = async (endpoint, method = 'GET', body) => {
    const response = await fetch(`${origin}${endpoint}`, { method, headers: { Origin: origin, Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) throw new Error(`Administrator ${endpoint} returned ${response.status}`);
    return response.json();
  };
  const state = await request('/api/admin/website-content');
  const preview = await request('/api/admin/website-content/preview', 'POST', { content: state.draft });
  if (preview.preview.rundown.length !== 13 || preview.preview.gallery.length !== 3 || !state.published?.rundown?.length) throw new Error('Editor content is incomplete.');
  const originalDraft = state.draft;
  const originalPublished = state.published;
  let restored = false;
  try {
    const override = structuredClone(originalPublished);
    override.rundownOverride = { mode: 'agenda', agendaId: override.rundown[0].id, status: 'live' };
    await request('/api/admin/website-content', 'PUT', { content: override });
    await request('/api/admin/website-content/publish', 'POST', {});
    const publicState = await (await fetch('http://127.0.0.1:3001/api/website-content')).json();
    if (publicState.content?.rundownOverride?.mode !== 'agenda') throw new Error('Published override is not visible through public API.');
    process.stdout.write(JSON.stringify({ adminLogin: true, draftAgenda: preview.preview.rundown.length, draftGallery: preview.preview.gallery.length, preview: true, overridePublished: true }) + '\n');
  } finally {
    await request('/api/admin/website-content', 'PUT', { content: originalPublished });
    await request('/api/admin/website-content/publish', 'POST', {});
    await request('/api/admin/website-content', 'PUT', { content: originalDraft });
    restored = true;
  }
  if (restored) process.stdout.write('Local published simulation and original editor draft restored.\n');
}
main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
