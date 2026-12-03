'use strict';

const { createPublicInvitationManagerServer } = require('../lib/invitation-manager-public-server');

const port = Number(process.env.PORT || 4178);
const host = process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1';
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write('PORT tidak valid.\n');
  process.exit(1);
}

let server;
try {
  server = createPublicInvitationManagerServer();
} catch {
  process.stderr.write('Invitation Manager tidak dapat dijalankan. Periksa konfigurasi service.\n');
  process.exit(1);
}

server.listen(port, host, () => {
  process.stdout.write(`INFINITY 8 Invitation Manager listening on port ${port}.\n`);
});
server.on('error', () => {
  process.stderr.write('Invitation Manager tidak dapat dijalankan.\n');
  process.exitCode = 1;
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
