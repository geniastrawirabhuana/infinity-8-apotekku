'use strict';

const { createEventPool } = require('../lib/event-db');
const { main: migrate } = require('./migrate-event-db');

async function main() {
  const url = new URL(process.env.DATABASE_URL || '');
  if (url.hostname !== '127.0.0.1' || url.port !== '55433') throw new Error('Refusing to target a non-local test database.');
  url.pathname = '/infinity8_test';
  await migrate({ pool: createEventPool(url.toString()) });
}

main().catch((error) => { process.stderr.write(`WO-052 test database migration failed: ${error.code || error.name}\n`); process.exitCode = 1; });
