'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createEventPool } = require('../lib/event-db');

async function main({ migrationsDir = path.join(__dirname, '..', 'db', 'migrations'),
  pool = createEventPool(process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL) } = {}) {
  if (!pool) throw new Error('DATABASE_URL is required.');
  let client;
  let locked = false;
  try {
    client = await pool.connect();
    await client.query('SELECT pg_advisory_lock(44151, 1)');
    locked = true;
    const files = (await fs.readdir(migrationsDir)).filter((file) => /^\d+_[a-z_]+\.sql$/.test(file)).sort();
    for (const file of files) {
      const version = file.slice(0, -4);
      const table = await client.query("SELECT to_regclass('public.schema_migrations') AS name");
      if (table.rows[0].name) {
        const applied = await client.query('SELECT 1 FROM schema_migrations WHERE version = $1', [version]);
        if (applied.rows.length) continue;
      }
      const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
      await client.query(sql);
      process.stdout.write(`Applied migration ${file}\n`);
    }
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock(44151, 1)').catch(() => {});
    if (client) client.release();
    await pool.end();
  }
}

if (require.main === module) main().catch(() => { process.stderr.write('Migration failed; check local database configuration.\n'); process.exitCode = 1; });

module.exports = { main };
