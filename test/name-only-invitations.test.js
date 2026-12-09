'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { recipientSlug } = require('../lib/short-links');
const { reserveNameSlug, slugHash } = require('../lib/name-invitation-slugs');
const { myRsvpByShortCode, resolveInvitation, submissionWithVerifiedName } = require('../lib/event-public-api');
const { createAppServer } = require('../server');

test('name slug normalization and hashed reservation identifiers are stable', () => {
  assert.equal(recipientSlug('PT Kimia Farma'), 'pt-kimia-farma');
  assert.equal(recipientSlug('Égar'), 'egar');
  assert.equal(slugHash('egar').length, 32);
  assert.notDeepEqual(slugHash('egar'), slugHash('egar-2'));
});

test('slug reservation adds a numeric suffix for another recipient and preserves prior aliases', async () => {
  const reservations = new Map();
  const links = new Map();
  const client = { async query(sql, values = []) {
    if (sql.includes('FROM invitation_short_links WHERE code')) return { rows: links.has(values[0]) ? [{ guest_ref: links.get(values[0]) }] : [] };
    if (sql.includes('INSERT INTO invitation_slug_reservations')) {
      const key = values[0].toString('hex');
      if (!reservations.has(key)) reservations.set(key, values[1]);
      return { rows: [] };
    }
    if (sql.includes('FROM invitation_slug_reservations')) {
      const value = reservations.get(values[0].toString('hex'));
      return { rows: value ? [{ guest_ref: value }] : [] };
    }
    return { rows: [] };
  } };
  const first = await reserveNameSlug(client, 'guest-1', 'Egar');
  links.set(first, 'guest-1');
  const second = await reserveNameSlug(client, 'guest-2', 'Egar');
  assert.equal(first, 'egar');
  assert.equal(second, 'egar-2');
  assert.equal(await reserveNameSlug(client, 'guest-1', 'Egar'), 'egar');
  const renamed = await reserveNameSlug(client, 'guest-1', 'Egar Utama');
  assert.equal(renamed, 'egar-utama');
  links.set('egar', 'guest-1'); // old name remains an alias after rename
  assert.equal(await reserveNameSlug(client, 'guest-3', 'Egar'), 'egar-3');
});

test('name URLs cannot read personal RSVP history or use public token-resolution API', async () => {
  const pool = { async query() { return { rows: [{ is_name_slug: true }] }; } };
  assert.equal((await myRsvpByShortCode(pool, 'egar')).statusCode, 403);
  assert.deepEqual(await resolveInvitation(pool, { code: 'egar' }, 'unused'), { valid: false, guest: null });
});

test('name-only invitation RSVP always uses verified database name and ignores a changed client value', () => {
  const verified = { id: 'guest-uuid', guest_name: 'Ratih Dyantari', is_name_slug: true };
  assert.equal(submissionWithVerifiedName({ name: 'Changed by browser' }, verified).name, 'Ratih Dyantari');
  assert.equal(submissionWithVerifiedName({ name: '' }, { ...verified, is_name_slug: false }).name, 'Ratih Dyantari');
  assert.equal(submissionWithVerifiedName({ name: 'Edited public RSVP' }, null).name, 'Edited public RSVP');
});

test('personal URL SSR resolves its recipient with private cache headers and marks name-only URLs', async (t) => {
  const now = Date.UTC(2026, 11, 7);
  const pool = { async query() { return { rows: [{ guest_name: 'Egar Example', is_name_slug: true, expires_at: new Date(now + 60_000) }] }; } };
  const server = createAppServer({ pool, now: () => now });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/u/egar`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store, max-age=0');
  assert.match(html, /data-invitation-code="egar" data-invitation-type="name"/u);
  assert.match(html, /id="cover-guest-name">Egar Example</u);
  assert.match(html, /id="rsvp-name"[^>]*value="Egar Example"[^>]*readonly aria-readonly="true"/u);
  assert.match(html, /<form id="rsvp-form" hidden>/u);
});

test('RSVP availability for a guessed name URL exposes only whether it remains usable', async (t) => {
  const now = Date.UTC(2026, 11, 7);
  const pool = { async query(sql) {
    if (sql.includes('SELECT g.id, g.guest_id, g.guest_name')) return { rows: [{ id: '11111111-1111-4111-8111-111111111111', guest_id: 'G001', guest_name: 'Private Guest', is_name_slug: true }] };
    if (sql.includes('SELECT EXISTS')) return { rows: [{ submitted: true }] };
    throw new Error('Unexpected public RSVP status query.');
  } };
  const server = createAppServer({ pool, now: () => now });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/rsvp/status?code=private-guest`);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(body, { available: false });
  assert.equal(response.headers.get('cache-control'), 'no-store, max-age=0');
  assert.doesNotMatch(JSON.stringify(body), /Private Guest|G001|attending|guestCount|message/u);
});

test('unknown and deleted invitation slugs render branded 404, never the public invitation', async (t) => {
  const now = Date.UTC(2026, 11, 7);
  const pool = { async query(_sql, [slug]) {
    if (slug === 'deleted-recipient') return { rows: [] }; // void/deleted rows are excluded by the DB lookup
    return { rows: [] };
  } };
  const server = createAppServer({ pool, now: () => now });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  for (const slug of ['unknown-recipient', 'deleted-recipient']) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/u/${slug}`);
    const html = await response.text();
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'no-store, max-age=0');
    assert.match(html, /Undangan Tidak Ditemukan/u);
    assert.doesNotMatch(html, /id="cover-guest-name"/u);
  }
});

test('malformed /u paths cannot fall through to the public invitation', async (t) => {
  const server = createAppServer({ pool: { async query() { throw new Error('lookup must not run'); } } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/u/not%2Fa%2Fslug`);
  assert.equal(response.status, 404);
  assert.match(await response.text(), /Undangan Tidak Ditemukan/u);
});

test('expired name slug renders branded expiry page from backend validation', async (t) => {
  const now = Date.UTC(2026, 11, 7);
  const pool = { async query() { return { rows: [{ guest_name: 'Private Name', is_name_slug: true, expires_at: new Date(now) }] }; } };
  const server = createAppServer({ pool, now: () => now });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/u/private-name`);
  const html = await response.text();
  assert.equal(response.status, 410);
  assert.equal(response.headers.get('cache-control'), 'no-store, max-age=0');
  assert.match(html, /Undangan Telah Berakhir/u);
  assert.doesNotMatch(html, /Private Name/u);
});

test('event reset keeps slug reservation fingerprints and does not drop that table', async () => {
  const fs = require('node:fs');
  const migration = fs.readFileSync('db/migrations/008_name_only_invitation_urls.sql', 'utf8');
  const reset = fs.readFileSync('db/migrations/007_secure_event_data_reset.sql', 'utf8');
  assert.match(migration, /slug_hash bytea PRIMARY KEY/u);
  assert.doesNotMatch(reset, /invitation_slug_reservations/u);
});
