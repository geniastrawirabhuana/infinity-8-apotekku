'use strict';

const { createEventPool } = require('../lib/event-db');

async function main() {
  const url = new URL(process.env.DATABASE_URL || '');
  if (url.hostname !== '127.0.0.1' || url.port !== '55433') throw new Error('Refusing a non-local PostgreSQL server.');
  url.pathname = '/infinity8_wo052_demo';

  const response = await fetch('https://infinity8.apotekku.com/api/website-content');
  if (!response.ok) throw new Error(`Published CMS GET returned HTTP ${response.status}.`);
  const payload = await response.json();
  if (payload.published !== true || !payload.content || !Array.isArray(payload.content.rundown)) throw new Error('Published CMS content is unavailable.');

  const pool = createEventPool(url.toString());
  try {
    const database = (await pool.query('SELECT current_database() AS name')).rows[0]?.name;
    if (database !== 'infinity8_wo052_demo') throw new Error('Preview database name did not match the isolated demo database.');
    const result = await pool.query('UPDATE website_content_state SET published = $1::jsonb WHERE singleton = true RETURNING published', [JSON.stringify(payload.content)]);
    if (result.rowCount !== 1) throw new Error('The local preview content row is missing.');
    const content = result.rows[0].published;
    process.stdout.write(`${JSON.stringify({ database, updatedColumn: 'published', agendaCount: content.rundown.length, visibleAgendaCount: content.rundown.filter((item) => item.visible).length, eventDate: content.event.date, registrationTime: content.event.registrationTime, startTime: content.event.startTime, endTime: content.event.endTime })}\n`);
  } finally { await pool.end(); }
}

if (require.main === module) main().catch((error) => { process.stderr.write(`WO-067 local preview refresh failed: ${error.message}\n`); process.exitCode = 1; });

module.exports = { main };
