'use strict';

const { spawnSync } = require('node:child_process');

function main() {
  const url = new URL(process.env.DATABASE_URL || '');
  if (url.hostname !== '127.0.0.1' || url.port !== '55433') throw new Error('Refusing to run database tests without local PostgreSQL on 127.0.0.1:55433.');
  url.pathname = '/infinity8_test';
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^(?:DATABASE_URL|MIGRATION_DATABASE_URL|INVITATION_.*|PUBLIC_BASE_URL|ADMIN_PROXY_URL|NODE_ENV|TRUST_RAILWAY_PROXY|TEST_DATABASE_URL|PG(?:HOST|PORT|DATABASE|USER|PASSWORD|SSLMODE))$/u.test(name)) delete env[name];
  env.TEST_DATABASE_URL = url.toString();
  const command = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(command, ['test'], { env, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

try { main(); } catch (error) { process.stderr.write(`WO-052 isolated tests not started: ${error.message}\n`); process.exitCode = 1; }
