'use strict';

const { createHash } = require('node:crypto');
const { recipientSlug } = require('./short-links');

function slugHash(slug) {
  return createHash('sha256').update(slug, 'utf8').digest();
}

async function reserveNameSlug(client, guestRef, name) {
  const base = recipientSlug(name);
  for (let suffix = 1; suffix < 100_000; suffix += 1) {
    const candidate = suffix === 1 ? base : `${base}-${suffix}`;
    const digest = slugHash(candidate);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`invitation-slug:${candidate}`]);
    const occupiedLink = await client.query('SELECT guest_ref FROM invitation_short_links WHERE code = $1', [candidate]);
    if (occupiedLink.rows.length && occupiedLink.rows[0].guest_ref !== guestRef) continue;
    await client.query(`INSERT INTO invitation_slug_reservations (slug_hash, guest_ref)
      VALUES ($1, $2) ON CONFLICT (slug_hash) DO NOTHING`, [digest, guestRef]);
    const reservation = await client.query('SELECT guest_ref FROM invitation_slug_reservations WHERE slug_hash = $1', [digest]);
    if (reservation.rows[0]?.guest_ref === guestRef) return candidate;
  }
  throw new Error('Tidak dapat menentukan slug undangan yang unik.');
}

module.exports = { reserveNameSlug, slugHash };
