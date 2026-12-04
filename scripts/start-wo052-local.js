'use strict';

const service = process.argv[2];
if (!['web', 'admin'].includes(service)) throw new Error('Choose local service web or admin.');
const url = new URL(process.env.DATABASE_URL || '');
if (url.hostname !== '127.0.0.1' || url.port !== '55433') throw new Error('Refusing a non-local PostgreSQL server.');
url.pathname = '/infinity8_wo052_demo';
process.env.DATABASE_URL = url.toString();
process.env.NODE_ENV = 'development';
const webPort = Number(process.env.WO052_WEB_PORT || 3000);
const adminPort = Number(process.env.WO052_ADMIN_PORT || 4178);
process.env.PUBLIC_BASE_URL = `http://127.0.0.1:${webPort}`;
const port = service === 'web' ? webPort : adminPort;
process.env.PORT = String(port);
const server = service === 'web'
  ? require('../server').createAppServer()
  : require('../lib/invitation-manager-public-server').createPublicInvitationManagerServer();
server.listen(port, '127.0.0.1', () => process.stdout.write(`WO-052 ${service} local server ready at http://127.0.0.1:${port}/\n`));
server.on('error', (error) => { process.stderr.write(`WO-052 ${service} local server failed (${error.code || error.name}).\n`); process.exitCode = 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
