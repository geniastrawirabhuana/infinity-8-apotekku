'use strict';
const crypto = require('node:crypto');
const { Pool } = require('pg');
async function main() {
  const db = new URL(process.env.DATABASE_URL || '');
  if (db.hostname !== '127.0.0.1' || db.port !== '55433') throw new Error('Local database only.');
  db.pathname = '/infinity8_wo052_demo';
  const origin = 'http://127.0.0.1:3001';
  const pool = new Pool({ connectionString: db.toString() });
  try {
    const response = await fetch(`${origin}/api/rsvp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'UAT WO-052 RSVP langsung', attendance: 'attending', message: 'Ucapan sintetis untuk verifikasi lokal.', submissionId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID() }) });
    const body = await response.json();
    const row = await pool.query("SELECT id, guest_ref, submitter_name, attendance_status FROM rsvp_responses WHERE submitter_name = 'UAT WO-052 RSVP langsung' ORDER BY created_at DESC LIMIT 1");
    const wall = await (await fetch(`${origin}/api/guestbook/messages`)).json();
    const content = await (await fetch(`${origin}/api/website-content`)).json();
    process.stdout.write(JSON.stringify({ status: response.status, saved: body.saved, directPersisted: row.rows.length === 1 && row.rows[0].guest_ref === null, attendance: row.rows[0]?.attendance_status, wallCount: wall.messages?.length, publishedContent: content.published, agenda: content.content?.rundown?.length, gallery: content.content?.gallery?.length }) + '\n');
    if (!response.ok || !body.saved || row.rows.length !== 1 || row.rows[0].guest_ref !== null) process.exitCode = 1;
  } finally { await pool.end(); }
}
main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
