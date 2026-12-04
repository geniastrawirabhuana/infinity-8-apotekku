BEGIN;

CREATE TABLE IF NOT EXISTS invitation_short_links (
  code varchar(160) PRIMARY KEY,
  guest_ref uuid NOT NULL REFERENCES guests(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT '2026-12-31 00:00:00+08'
);
CREATE INDEX IF NOT EXISTS invitation_short_links_guest_idx ON invitation_short_links (guest_ref);

CREATE TABLE IF NOT EXISTS website_content_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  draft jsonb NOT NULL DEFAULT '{}'::jsonb,
  published jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by varchar(128),
  published_at timestamptz,
  published_by varchar(128),
  CHECK (jsonb_typeof(draft) = 'object'),
  CHECK (published IS NULL OR jsonb_typeof(published) = 'object')
);
INSERT INTO website_content_state (singleton, draft) VALUES (true, '{
  "event":{"name":"INFINITY 8 — 8th Anniversary ApotekKU","theme":"Charity for Humanity","tagline":"Peduli Tanpa Henti","description":"","date":"2026-12-30","registrationTime":"","startTime":"","endTime":"","countdownTarget":"","visible":false},
  "rundown":[
    {"id":"agenda-01","start":"08:00","end":"09:00","title":"Registrasi barcode, coffee break, dan pembukaan pameran","description":"","icon":"◆","visible":true},
    {"id":"agenda-02","start":"09:00","end":"09:10","title":"Pembukaan, doa lintas agama, Indonesia Raya, dan Mars ApotekKU","description":"","icon":"◇","visible":true},
    {"id":"agenda-03","start":"09:10","end":"09:20","title":"Video Laporan Kebaikan berdasarkan Tri Hita Karana","description":"","icon":"✦","visible":true},
    {"id":"agenda-04","start":"09:20","end":"09:45","title":"Sambutan Ketua Panitia, perwakilan pemerintah, dan perwakilan prinsipal","description":"","icon":"◇","visible":true},
    {"id":"agenda-05","start":"09:45","end":"10:05","title":"Arahan visi ApotekKU oleh Direktur Utama menuju 200 outlet pada 2030","description":"","icon":"◆","visible":true},
    {"id":"agenda-06","start":"10:05","end":"10:25","title":"Deklarasi GPP Bintang 5 untuk 100 outlet","description":"","icon":"✦","visible":true},
    {"id":"agenda-07","start":"10:25","end":"10:35","title":"Penyerahan simbolis program kepada perwakilan penerima","description":"","icon":"◇","visible":true},
    {"id":"agenda-08","start":"10:35","end":"10:45","title":"Potong tumpeng","description":"","icon":"◆","visible":true},
    {"id":"agenda-09","start":"10:45","end":"11:05","title":"Hiburan InsanKU dan ramah tamah","description":"","icon":"✦","visible":true},
    {"id":"agenda-10","start":"11:05","end":"12:00","title":"Makan siang dan kunjungan pameran","description":"","icon":"◇","visible":true},
    {"id":"agenda-11","start":"12:00","end":"13:00","title":"Penampilan guest star KIS Band","description":"","icon":"◆","visible":true},
    {"id":"agenda-12","start":"13:00","end":"13:45","title":"Pengumuman undian member","description":"","icon":"✦","visible":true},
    {"id":"agenda-13","start":"13:45","end":"14:00","title":"Foto bersama dan penutupan","description":"","icon":"◇","visible":true}
  ],
  "location":{"venue":"Aston Denpasar Hotel & Convention Center","address":"Jalan Gatot Subroto Barat No. 283 Denpasar, Bali 80111 Indonesia","mapsUrl":"https://www.google.com/maps/dir/?api=1&destination=Aston%20Denpasar%20Hotel%20%26%20Convention%20Center","mapsEmbedUrl":"https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3944.5446294893322!2d115.20359527415319!3d-8.639638087849951!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x2dd2409b05b69a35%3A0xaa9f26310a950b49!2sAston%20Denpasar%20Hotel%20%26%20Convention%20Center!5e0!3m2!1sid!2sid!4v1796284792684!5m2!1sid!2sid","active":false},
  "contact":{"name":"","whatsapp":"","message":"","active":false},
  "gallery":[],
  "cover":{"logo":"assets/brand/infinity/01_Logo_Vertikal/Infinity_vertikal_merah.svg","theme":"Charity for Humanity","tagline":"Peduli Tanpa Henti","logoVisible":true},
  "footer":{"contact":"","instagram":"","website":"","links":[]},
  "rundownOverride":{"mode":"automatic","agendaId":"","status":""}
}'::jsonb) ON CONFLICT (singleton) DO NOTHING;

INSERT INTO schema_migrations (version) VALUES ('005_website_content_and_short_links') ON CONFLICT DO NOTHING;
GRANT SELECT ON invitation_short_links, website_content_state TO infinity8_web;
GRANT SELECT, INSERT ON invitation_short_links TO infinity8_admin;
GRANT SELECT, UPDATE ON website_content_state TO infinity8_admin;
GRANT INSERT ON admin_audit_logs TO infinity8_admin;
COMMIT;
