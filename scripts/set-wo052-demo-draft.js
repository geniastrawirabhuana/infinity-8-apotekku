'use strict';

const { createEventPool } = require('../lib/event-db');

async function main() {
  const url = new URL(process.env.DATABASE_URL || '');
  if (url.hostname !== '127.0.0.1' || url.port !== '55433') throw new Error('Refusing a non-local PostgreSQL server.');
  url.pathname = '/infinity8_wo052_demo';
  const pool = createEventPool(url.toString());
  try {
    const state = await pool.query('SELECT published FROM website_content_state WHERE singleton=true');
    if (!state.rows[0]?.published?.event?.name?.includes('SIMULASI UAT WO-052')) throw new Error('Expected only the synthetic WO-052 demo publication.');
    const draft = structuredClone(state.rows[0].published);
    draft.event.name = 'DRAFT UAT WO-052 — hanya pratinjau administrator';
    draft.event.description = 'Contoh konten draft lokal. Tidak terlihat oleh pengunjung hingga dipublikasikan.';
    draft.cover.logo = 'assets/logo/logo.png';
    draft.contact = { name: 'Kontak UAT (contoh)', whatsapp: '6200000000000', message: 'Pesan simulasi dari UAT lokal.', active: false };
    await pool.query('UPDATE website_content_state SET draft=$1::jsonb, updated_at=now(), updated_by=$2 WHERE singleton=true', [JSON.stringify(draft), 'local-wo052-seed']);
    process.stdout.write('Synthetic local draft configured with ApotekKU logo and inactive test WhatsApp contact.\n');
  } finally { await pool.end(); }
}

main().catch((error) => { process.stderr.write(`WO-052 local draft setup failed: ${error.message}\n`); process.exitCode = 1; });
