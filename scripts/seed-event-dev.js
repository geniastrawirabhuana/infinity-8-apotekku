'use strict';

const fs = require('node:fs');
const { createEventPool } = require('../lib/event-db');
const { issueInvitation } = require('../lib/invitations');
const { tokenDigest } = require('../lib/event-public-api');

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const publicUrl = process.env.PUBLIC_BASE_URL;
  const secret = process.env.INVITATION_TOKEN_SECRET;
  if (process.env.NODE_ENV === 'production' || !/^postgres(?:ql)?:\/\/[^@]*@?127\.0\.0\.1:55433\/infinity8_dev$/u.test(databaseUrl || '') || publicUrl !== 'http://localhost:3000') {
    throw new Error('Development seed requires the isolated loopback database and localhost public URL.');
  }
  const destination = 'data/wo044-local-links.json';
  if (fs.existsSync(destination)) throw new Error('Synthetic invitations already exist.');
  const pool = createEventPool(databaseUrl);
  try {
    const links = [];
    for (let number = 1; number <= 10; number += 1) {
      const guestId = `TEST${String(number).padStart(3, '0')}`;
      const guestName = `Synthetic UAT Guest ${number}`;
      const token = issueInvitation({ guestId, guestName }, secret);
      const result = await pool.query('INSERT INTO guests (guest_id, guest_name, token_digest) VALUES ($1, $2, $3) RETURNING id', [guestId, guestName, tokenDigest(token)]);
      links.push({ guestId, invitationUrl: `${publicUrl}/#/undangan/${token}` });
      if (number <= 8) await pool.query(`INSERT INTO guestbook_messages (guest_ref, guest_name, message, status, published_at)
        VALUES ($1, $2, $3, 'published', now())`, [result.rows[0].id, guestName, `Ucapan sintetis untuk pengujian ${number}.`]);
    }
    fs.writeFileSync(destination, JSON.stringify(links, null, 2), { flag: 'wx', mode: 0o600 });
    process.stdout.write('Synthetic local UAT data prepared.\n');
  } finally { await pool.end(); }
}

if (require.main === module) main().catch(() => { process.stderr.write('Synthetic seed failed; verify isolated local configuration.\n'); process.exitCode = 1; });
