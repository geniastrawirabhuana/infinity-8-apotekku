'use strict';

// Destructive operation: run only after an explicit decision to erase local UAT data.
const fs = require('node:fs');
const readline = require('node:readline/promises');
const { createEventPool, withTransaction } = require('../lib/event-db');

async function main() {
  const value = process.env.DATABASE_URL || '';
  let url;
  try { url = new URL(value); } catch { throw new Error('A development DATABASE_URL is required.'); }
  if (process.env.NODE_ENV === 'production' || !['postgres:', 'postgresql:'].includes(url.protocol)
    || url.hostname !== '127.0.0.1' || !['5433', '55433'].includes(url.port)
    || url.pathname !== '/infinity8_dev' || url.search || url.hash) {
    throw new Error('Reset is restricted to the isolated loopback infinity8_dev database.');
  }
  const backup = process.env.WO044_VERIFIED_BACKUP || '';
  if (!backup || !fs.statSync(backup).isFile() || fs.statSync(backup).size === 0) throw new Error('A verified development backup is required.');
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Interactive confirmation is required.');
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('This permanently deletes local development guests, RSVP and messages. Type RESET infinity8_dev to proceed: ');
  prompt.close();
  if (answer !== 'RESET infinity8_dev') throw new Error('Reset cancelled.');
  const pool = createEventPool(value);
  try {
    await withTransaction(pool, async (client) => {
      const target = await client.query('SELECT current_database() AS name, inet_server_addr()::text AS host, inet_server_port() AS port');
      if (target.rows[0].name !== 'infinity8_dev' || target.rows[0].host !== '127.0.0.1' || target.rows[0].port !== Number(url.port)) throw new Error('Connected database does not match the approved local target.');
      await client.query('TRUNCATE rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guest_token_claims, guests RESTART IDENTITY');
      await client.query(`UPDATE event_settings SET setting_value = CASE setting_key
        WHEN 'guestbook_enabled' THEN 'true' WHEN 'publication_mode' THEN 'manual'
        WHEN 'max_message_length' THEN '500' WHEN 'messages_per_guest' THEN '3'
        WHEN 'public_page_size' THEN '5' ELSE setting_value END, updated_at = now(), updated_by = NULL`);
    });
    console.log('Local development registry reset completed. Previously exported UAT links must no longer be used for RSVP.');
  } finally { await pool.end(); }
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
