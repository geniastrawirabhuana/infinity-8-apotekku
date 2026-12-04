'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAppServer } = require('../server');
const { createEventPool } = require('../lib/event-db');

test('public invitation stays readable while RSVP database is unavailable', async () => {
  const server = createAppServer({ pool: null });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const home = await fetch(base);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Buka Undangan/u);
    const config = await fetch(`${base}/api/guestbook/config`);
    assert.equal(config.status, 503);
    const submit = await fetch(`${base}/api/rsvp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(submit.status, 503);
    assert.doesNotMatch(JSON.stringify(await submit.json()), /saved.*true/u);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('RSVP endpoint rate limits repeated invalid tokens and rejects oversized bodies', { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async () => {
  const pool = createEventPool(process.env.TEST_DATABASE_URL);
  const server = createAppServer({ pool, secret: 'ab'.repeat(32) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const oversized = await fetch(`${base}/api/rsvp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'x'.repeat(9000) }) });
    assert.equal(oversized.status, 413);
    const send = () => fetch(`${base}/api/rsvp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'v2.invalid' }) });
    for (let index = 0; index < 11; index += 1) assert.equal((await send()).status, 403);
    assert.equal((await send()).status, 429);
  } finally { await new Promise((resolve) => server.close(resolve)); await pool.end(); }
});
