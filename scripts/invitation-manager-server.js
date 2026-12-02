'use strict';

const { createInvitationManagerServer, managerBaseUrl } = require('../lib/invitation-manager-server');

const port = Number(process.env.INVITATION_MANAGER_PORT || 4178);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write('INVITATION_MANAGER_PORT tidak valid.\n');
  process.exit(1);
}

const server = createInvitationManagerServer();
server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`Invitation Manager tersedia di http://127.0.0.1:${port}/\n`);
  process.stdout.write(`Secret tersedia: ${/^[\da-fA-F]{64}$/.test(process.env.INVITATION_TOKEN_SECRET || '') ? 'ya' : 'tidak'}; URL publik valid: ${managerBaseUrl(process.env.PUBLIC_BASE_URL || '') ? 'ya' : 'tidak'}.\n`);
});
server.on('error', () => {
  process.stderr.write('Invitation Manager tidak dapat dijalankan. Periksa port lokal.\n');
  process.exitCode = 1;
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
