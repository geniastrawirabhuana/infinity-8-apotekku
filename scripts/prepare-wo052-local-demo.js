'use strict';

const { Client } = require('pg');
const { createEventPool } = require('../lib/event-db');
const { main: migrate } = require('./migrate-event-db');

async function main() {
  const url = new URL(process.env.DATABASE_URL || '');
  if (url.hostname !== '127.0.0.1' || url.port !== '55433') throw new Error('Refusing a non-local PostgreSQL server.');
  const databaseUrl = new URL(url);
  databaseUrl.pathname = '/infinity8_wo052_demo';
  url.pathname = '/postgres';
  const admin = new Client({ connectionString: url.toString(), connectionTimeoutMillis: 3000 });
  try {
    await admin.connect();
    const found = await admin.query("SELECT 1 FROM pg_database WHERE datname='infinity8_wo052_demo'");
    if (!found.rows.length) await admin.query('CREATE DATABASE infinity8_wo052_demo');
    else process.stdout.write('Using existing isolated WO-052 demo database; existing data is preserved.\n');
  } finally { await admin.end(); }
  await migrate({ pool: createEventPool(databaseUrl.toString()) });
}

main().catch((error) => { process.stderr.write(`WO-052 local database preparation failed: ${error.code || error.name}\n`); process.exitCode = 1; });
