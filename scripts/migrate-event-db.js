'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createEventPool } = require('../lib/event-db');

async function main() {
  const pool = createEventPool();
  if (!pool) throw new Error('DATABASE_URL is required.');
  try {
    const dir = path.join(__dirname, '..', 'db', 'migrations');
    const files = (await fs.readdir(dir)).filter((file) => /^\d+_[a-z_]+\.sql$/.test(file)).sort();
    for (const file of files) {
      const version = file.slice(0, -4);
      const table = await pool.query("SELECT to_regclass('public.schema_migrations') AS name");
      if (table.rows[0].name) {
        const applied = await pool.query('SELECT 1 FROM schema_migrations WHERE version = $1', [version]);
        if (applied.rows.length) continue;
      }
      const sql = await fs.readFile(path.join(dir, file), 'utf8');
      await pool.query(sql);
      process.stdout.write(`Applied migration ${file}\n`);
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) main().catch(() => { process.stderr.write('Migration failed; check local database configuration.\n'); process.exitCode = 1; });
