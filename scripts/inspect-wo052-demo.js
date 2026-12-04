'use strict';
const { Pool } = require('pg');
async function main() {
  const url = new URL(process.env.DATABASE_URL);
  if (url.hostname !== '127.0.0.1' || url.port !== '55433') throw new Error('Local database only');
  url.pathname = '/infinity8_wo052_demo';
  const pool = new Pool({ connectionString: url.toString() });
  try {
    const guests = await pool.query('SELECT count(*)::int AS total FROM guests');
    const links = await pool.query("SELECT g.guest_id, g.guest_name, s.code FROM guests g JOIN invitation_short_links s ON s.guest_ref = g.id WHERE g.guest_id IN ('DEMO052-A','DEMO052-B','DEMO052-C') ORDER BY g.guest_id");
    const rows = await pool.query('SELECT draft, published FROM website_content_state WHERE singleton = true');
    const { draft, published } = rows.rows[0];
    const live = published?.rundown?.[0];
    const simulation = live && published?.event?.date ? `${published.event.date}T${live.start}:30` : null;
    process.stdout.write(JSON.stringify({ guests: guests.rows[0].total, links: links.rows.map((row) => ({ guestId: row.guest_id, name: row.guest_name, url: `http://127.0.0.1:3001/u/${row.code}` })), draftAgenda: draft?.rundown?.length, draftGallery: draft?.gallery?.length, publishedAgenda: published?.rundown?.length, publishedGallery: published?.gallery?.length, published: Boolean(published), simulationUrl: simulation ? `http://127.0.0.1:3001/?simulateWita=${simulation}` : null }) + '\n');
  } finally { await pool.end(); }
}
main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
