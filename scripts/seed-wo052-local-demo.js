'use strict';

const crypto = require('node:crypto');
const { createEventPool } = require('../lib/event-db');
const { issueInvitation } = require('../lib/invitations');
const { tokenDigest } = require('../lib/event-public-api');
const { createShortCode } = require('../lib/short-links');

function currentWita() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
}
function shiftTime(hour, minute, amount) {
  const total = (Number(hour) * 60 + Number(minute) + amount + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

async function main() {
  const url = new URL(process.env.DATABASE_URL || '');
  if (url.hostname !== '127.0.0.1' || url.port !== '55433') throw new Error('Refusing a non-local PostgreSQL server.');
  url.pathname = '/infinity8_wo052_demo';
  process.env.DATABASE_URL = url.toString();
  if (!/^[\da-f]{64}$/iu.test(process.env.INVITATION_TOKEN_SECRET || '')) throw new Error('Local invitation secret is not configured.');
  const pool = createEventPool(url.toString());
  try {
    const existing = await pool.query("SELECT count(*)::int AS count FROM guests WHERE guest_id LIKE 'DEMO052-%'");
    if (existing.rows[0].count) throw new Error('Demo records already exist; preserving them without modification.');
    const { year, month, day, hour, minute } = currentWita();
    const nowStart = shiftTime(hour, minute, -2);
    const nowEnd = shiftTime(hour, minute, 5);
    const nextStart = shiftTime(hour, minute, 8);
    const nextEnd = shiftTime(hour, minute, 15);
    const date = `${year}-${month}-${day}`;
    const syntheticContent = {
      event: { name: 'SIMULASI UAT WO-052 — LOKAL', theme: 'Demo lokal · bukan informasi produksi', tagline: 'Peduli Tanpa Henti', description: 'Konten sintetis untuk pemeriksaan lokal.', date, registrationTime: nowStart, startTime: nowStart, endTime: nextEnd, countdownTarget: `${date}T${nextStart}:00+08:00`, visible: true },
      rundown: [
        { id: 'demo-live-now', start: nowStart, end: nowEnd, title: 'Agenda simulasi yang sedang berlangsung', description: 'Indikator dan progress bar ini hanya untuk UAT lokal.', icon: '◆', visible: true },
        { id: 'demo-next-agenda', start: nextStart, end: nextEnd, title: 'Agenda simulasi berikutnya', description: 'Jeda sebelum agenda ini dimulai.', icon: '✦', visible: true }
      ],
      location: { venue: 'Aston Denpasar Hotel & Convention Center', address: 'Jalan Gatot Subroto Barat No. 283 Denpasar, Bali 80111 Indonesia', mapsUrl: 'https://www.google.com/maps/dir/?api=1&destination=Aston%20Denpasar%20Hotel%20%26%20Convention%20Center', mapsEmbedUrl: 'https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3944.5446294893322!2d115.20359527415319!3d-8.639638087849951!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x2dd2409b05b69a35%3A0xaa9f26310a950b49!2sAston%20Denpasar%20Hotel%20%26%20Convention%20Center!5e0!3m2!1sid!2sid', active: true },
      contact: { name: 'Kontak UAT (contoh)', whatsapp: '6200000000000', message: 'Pesan simulasi UAT lokal.', active: false },
      gallery: [],
      cover: { logo: 'assets/brand/infinity/01_Logo_Vertikal/Infinity_vertikal_merah.svg', theme: 'Charity for Humanity', tagline: 'Peduli Tanpa Henti', logoVisible: true },
      footer: { contact: 'Konten footer sintetis UAT lokal', instagram: '', website: '', links: [] },
      rundownOverride: { mode: 'automatic', agendaId: '', status: '' }
    };
    const guests = [];
    for (const [index, suffix] of ['A', 'B', 'C'].entries()) {
      const guestId = `DEMO052-${suffix}`;
      const guestName = `UAT WO-052 Tamu ${suffix}`;
      const token = issueInvitation({ guestId, guestName }, process.env.INVITATION_TOKEN_SECRET);
      const code = createShortCode(guestName, true);
      const guest = await pool.query("INSERT INTO guests (guest_id, guest_name, invitation_status, token_digest) VALUES ($1,$2,'exported',$3) RETURNING id", [guestId, guestName, tokenDigest(token)]);
      await pool.query('INSERT INTO invitation_short_links (code, guest_ref) VALUES ($1,$2)', [code, guest.rows[0].id]);
      guests.push({ id: guest.rows[0].id, guestId, guestName, code, attending: index === 0 ? 'attending' : index === 1 ? 'not_attending' : null });
    }
    for (const guest of guests.filter((item) => item.attending)) {
      await pool.query('INSERT INTO rsvp_responses (guest_ref, submitter_name, attendance_status, guest_count, invitation_source, submission_id) VALUES ($1,$2,$3,$4,$5,$6)', [guest.id, guest.guestName, guest.attending, guest.attending === 'attending' ? 1 : 0, 'personal', crypto.randomUUID()]);
    }
    for (let index = 0; index < 6; index += 1) {
      const guest = guests[index % guests.length];
      await pool.query("INSERT INTO guestbook_messages (guest_ref, guest_name, message, status, published_at, invitation_source, submission_id, created_at) VALUES ($1,$2,$3,'published',now(),'personal',$4,now() - ($5::int * interval '1 minute'))", [guest.id, guest.guestName, `Ucapan demo ${index + 1}: semoga acara dan pelayanan ApotekKU berjalan lancar.`, crypto.randomUUID(), index]);
    }
    await pool.query("INSERT INTO guestbook_messages (guest_ref, guest_name, message, status, invitation_source, submission_id) VALUES ($1,$2,'Ucapan menunggu moderasi (demo lokal).','pending','personal',$3),($4,$5,'Ucapan disembunyikan (demo lokal).','hidden','personal',$6)", [guests[0].id, guests[0].guestName, crypto.randomUUID(), guests[1].id, guests[1].guestName, crypto.randomUUID()]);
    await pool.query('UPDATE website_content_state SET published = $1::jsonb, published_at = now(), published_by = $2 WHERE singleton = true', [JSON.stringify(syntheticContent), 'local-wo052-seed']);
    process.stdout.write(JSON.stringify({ demoDatabase: 'infinity8_wo052_demo', guests: guests.map(({ guestId, guestName, code }) => ({ guestId, guestName, url: `http://127.0.0.1:3000/u/${code}` })), rsvpRecords: 2, publishedMessages: 6, pendingMessages: 1, hiddenMessages: 1, publishedContent: 'synthetic-demo', liveAgenda: 'demo-live-now', nextAgenda: 'demo-next-agenda' }, null, 2) + '\n');
  } finally { await pool.end(); }
}

if (require.main === module) main().catch((error) => { process.stderr.write(`WO-052 local demo seed failed: ${error.message}\n`); process.exitCode = 1; });

module.exports = { main };
