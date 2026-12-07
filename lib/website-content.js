'use strict';

const fs = require('node:fs');
const path = require('node:path');
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const { DEFAULT_WHATSAPP_INVITATION_TEMPLATE, validateWhatsAppTemplate } = require('./whatsapp-captions');

function cleanText(value, max, optional = true) {
  if (typeof value !== 'string') throw new Error('Konten teks tidak valid.');
  const text = value.trim().normalize('NFC');
  if ((!optional && !text) || Array.from(text).length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) throw new Error('Panjang atau format konten tidak valid.');
  return text;
}

function safeHttps(value, allowedHosts) {
  if (!value) return '';
  if (typeof value !== 'string' || value.length > 2048) throw new Error('URL konten tidak valid.');
  let url;
  try { url = new URL(value); } catch { throw new Error('URL konten tidak valid.'); }
  if (url.protocol !== 'https:' || url.username || url.password || !allowedHosts.includes(url.hostname.toLowerCase())) throw new Error('Host URL konten tidak diizinkan.');
  return url.toString();
}

function googleDrivePreviewUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 2048) return '';
  let url;
  try { url = new URL(value); } catch { return ''; }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'drive.google.com' || url.username || url.password) return '';
  let id = '';
  const filePath = url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]{10,200})\/(?:view|preview)\/?$/u);
  if (filePath) id = filePath[1];
  else if (url.pathname === '/open') id = url.searchParams.get('id') || '';
  if (!/^[A-Za-z0-9_-]{10,200}$/u.test(id)) throw new Error('URL video Google Drive tidak valid.');
  const preview = new URL(`https://drive.google.com/file/d/${id}/preview`);
  const resourceKey = url.searchParams.get('resourcekey') || url.searchParams.get('resourceKey') || '';
  if (resourceKey && /^[A-Za-z0-9_-]{1,200}$/u.test(resourceKey)) preview.searchParams.set('resourcekey', resourceKey);
  return preview.toString();
}

function validateWebsiteContent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Buffer.byteLength(JSON.stringify(raw)) > 100_000) throw new Error('Format pengaturan website tidak valid.');
  const event = raw.event || {};
  const whatsappInvitation = raw.whatsappInvitation || {};
  const location = raw.location || {};
  const contact = raw.contact || {};
  const cover = raw.cover || {};
  const footer = raw.footer || {};
  if (event.date && !DATE.test(event.date)) throw new Error('Tanggal acara tidak valid.');
  if (event.date && !Number.isFinite(Date.parse(`${event.date}T00:00:00+08:00`))) throw new Error('Tanggal acara tidak valid.');
  for (const key of ['registrationTime', 'startTime', 'endTime']) if (event[key] && !TIME.test(event[key])) throw new Error('Waktu acara harus menggunakan format HH:MM.');
  if (event.startTime && event.endTime && event.startTime >= event.endTime) throw new Error('Jam mulai harus lebih awal dari jam selesai.');
  if (event.visible === true && (!event.name || !event.date)) throw new Error('Nama dan tanggal wajib diisi sebelum informasi acara dipublikasikan.');
  if (!Array.isArray(raw.rundown) || raw.rundown.length > 100 || !Array.isArray(raw.gallery) || raw.gallery.length > 30 || !Array.isArray(footer.links || [])) throw new Error('Daftar rundown, galeri, atau tautan tidak valid.');
  const rundown = raw.rundown.map((item) => {
    if (!item || typeof item !== 'object' || !TIME.test(item.start || '') || !TIME.test(item.end || '') || item.start >= item.end) throw new Error('Agenda memiliki waktu yang tidak valid.');
    return { id: cleanText(item.id || '', 80, false), start: item.start, end: item.end, title: cleanText(item.title || '', 180, false), description: cleanText(item.description || '', 500), icon: cleanText(item.icon || '', 24), visible: item.visible !== false };
  });
  const sorted = rundown.filter((item) => item.visible).slice().sort((a, b) => a.start.localeCompare(b.start));
  for (let i = 1; i < sorted.length; i += 1) if (sorted[i].start < sorted[i - 1].end) throw new Error('Waktu agenda saling bertumpuk.');
  const override = raw.rundownOverride && ['automatic', 'agenda', 'completed'].includes(raw.rundownOverride.mode)
    ? { mode: raw.rundownOverride.mode, agendaId: cleanText(raw.rundownOverride.agendaId || '', 80), status: cleanText(raw.rundownOverride.status || '', 24) }
    : { mode: 'automatic', agendaId: '', status: '' };
  if (override.mode === 'agenda' && (!['live', 'completed'].includes(override.status) || !rundown.some((item) => item.id === override.agendaId && item.visible))) throw new Error('Override rundown harus memilih agenda yang tampil dan status valid.');
  const gallery = raw.gallery.map((item) => {
    if (!item || typeof item !== 'object') throw new Error('Galeri tidak valid.');
    if (item.orientation !== undefined && !['auto', 'portrait', 'landscape'].includes(item.orientation)) throw new Error('Orientasi video harus otomatis, portrait, atau landscape.');
    const orientation = item.orientation || 'auto';
    const media = (value) => {
      if (!value) return '';
      const drivePreview = googleDrivePreviewUrl(value);
      if (drivePreview) return drivePreview;
      return safeHttps(value, ['www.youtube.com', 'youtube.com', 'youtu.be', 'player.vimeo.com', 'vimeo.com', 'infinity8.apotekku.com']);
    };
    const image = (value) => safeHttps(value || '', ['infinity8.apotekku.com']);
    return { title: cleanText(item.title || '', 120, false), description: cleanText(item.description || '', 500), videoUrl: media(item.videoUrl), imageUrl: image(item.imageUrl), thumbnail: image(item.thumbnail), ...(item.orientation === undefined ? {} : { orientation }), visible: item.visible !== false };
  });
  const logo = cleanText(cover.logo || '', 240);
  const approvedLogo = logo === 'assets/logo/logo.png' || logo.startsWith('assets/brand/');
  if (logo && (!approvedLogo || logo.includes('..') || logo.includes('\\'))) throw new Error('Pilih logo dari aset resmi yang tersedia.');
  if (logo && !fs.existsSync(path.join(__dirname, '..', logo))) throw new Error('Aset logo yang dipilih tidak tersedia.');
  let whatsapp = cleanText(contact.whatsapp || '', 32);
  whatsapp = whatsapp.replace(/[\s()+.-]/gu, '');
  if (whatsapp.startsWith('0')) whatsapp = `62${whatsapp.slice(1)}`;
  if (whatsapp.startsWith('8')) whatsapp = `62${whatsapp}`;
  if (whatsapp && !/^\d{8,15}$/u.test(whatsapp)) throw new Error('Nomor WhatsApp harus berupa nomor Indonesia/internasional yang valid.');
  const mapsUrl = safeHttps(location.mapsUrl || '', ['maps.google.com', 'www.google.com', 'google.com']);
  if (mapsUrl && !new URL(mapsUrl).pathname.startsWith('/maps/dir')) throw new Error('Gunakan tautan Google Maps Petunjuk Arah.');
  const mapsEmbedUrl = safeHttps(location.mapsEmbedUrl || '', ['www.google.com']);
  if (mapsEmbedUrl && !new URL(mapsEmbedUrl).pathname.startsWith('/maps/embed')) throw new Error('Gunakan URL embed Google Maps yang valid.');
  if (location.active === true && (!location.venue || !location.address || !mapsUrl)) throw new Error('Nama venue, alamat, dan URL petunjuk arah wajib diisi sebelum lokasi dipublikasikan.');
  if (contact.active === true && !whatsapp) throw new Error('Nomor WhatsApp yang valid wajib diisi sebelum kontak dipublikasikan.');
  if (event.countdownTarget && (!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\+08:00$/u.test(event.countdownTarget)
    || !Number.isFinite(Date.parse(event.countdownTarget)))) throw new Error('Target countdown harus mencantumkan waktu dan zona WITA +08:00 yang valid.');
  const footerLinks = (footer.links || []).map((item) => ({ label: cleanText(item.label || '', 60, false), url: safeHttps(item.url || '', ['infinity8.apotekku.com', 'www.instagram.com', 'instagram.com', 'www.facebook.com', 'facebook.com', 'www.youtube.com', 'youtube.com']) }));
  return {
    event: { name: cleanText(event.name || '', 160), theme: cleanText(event.theme || '', 120), tagline: cleanText(event.tagline || '', 160), description: cleanText(event.description || '', 1000), date: event.date || '', registrationTime: event.registrationTime || '', startTime: event.startTime || '', endTime: event.endTime || '', dressCode: cleanText(event.dressCode || '', 120), countdownTarget: cleanText(event.countdownTarget || '', 40), visible: event.visible === true },
    rundown,
    location: { venue: cleanText(location.venue || '', 160), address: cleanText(location.address || '', 300), mapsUrl, mapsEmbedUrl, active: location.active === true },
    contact: { name: cleanText(contact.name || '', 120), whatsapp, message: cleanText(contact.message || '', 500), active: contact.active === true },
    gallery,
    cover: { logo, theme: cleanText(cover.theme || '', 120), tagline: cleanText(cover.tagline || '', 160), logoVisible: cover.logoVisible !== false },
    footer: { contact: cleanText(footer.contact || '', 160), instagram: safeHttps(footer.instagram || '', ['www.instagram.com', 'instagram.com']), website: safeHttps(footer.website || '', ['infinity8.apotekku.com']), links: footerLinks },
    rundownOverride: override,
    whatsappInvitation: { template: validateWhatsAppTemplate(whatsappInvitation.template || DEFAULT_WHATSAPP_INVITATION_TEMPLATE) }
  };
}

module.exports = { googleDrivePreviewUrl, validateWebsiteContent };
