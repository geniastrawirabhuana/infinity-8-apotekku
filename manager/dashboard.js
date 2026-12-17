'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const nav = $('.dashboard-nav');
  const guestRegistry = $('#registered-guests-panel');
  const invitationElements = $('#dashboard-invitations');
  let csrfToken = '';
  let managerAuthenticated = false;
  let rsvpPage = 1;
  let messagePage = 1;
  let auditPage = 1;
  let guestPage = 1;
  let shortLinkPage = 1;
  let distributionPage = 1;
  let distributionPics = [];
  const requestVersions = new Map();
  const beginRequest = (key) => { const version = (requestVersions.get(key) || 0) + 1; requestVersions.set(key, version); return version; };
  const isLatestRequest = (key, version) => requestVersions.get(key) === version;
  let websiteDraft = null;
  let whatsappDefaultTemplate = '';
  let selectedCaption = null;
  window.addEventListener('manager-caption-preview', (event) => { selectedCaption = event.detail || null; });
  let whatsappWindow = null;
  let dashboardEvent = null;
  let dashboardEventState = 'loading';
  let renderedCheckpointDate = '';
  let resetSummary = null;
  let resetScope = '';
  let resetRequiredExports = [];
  const resetExported = new Set();
  const adminPath = (value) => window.InvitationManagerCore.adminPath(value);

  function setupWebsiteSettingsTabs() {
    const tabs = $('#website-settings-tabs');
    const form = $('#website-content-form');
    if (!tabs || !form || tabs.dataset.ready) return;
    tabs.dataset.ready = 'true';
    const categoryFor = (legend) => {
      const text = legend.textContent.toLowerCase();
      if (text.includes('rundown')) return 'rundown';
      if (text.includes('lokasi')) return 'location';
      if (text.includes('kontak')) return 'contact';
      if (text.includes('template undangan whatsapp')) return 'whatsapp-template';
      if (text.includes('galeri')) return 'gallery';
      if (text.includes('footer')) return 'footer';
      return 'event';
    };
    const fields = [...form.querySelectorAll(':scope > fieldset')];
    fields.forEach((field) => { field.dataset.settingsCategory = categoryFor(field.querySelector('legend')); });
    const select = (category) => {
      tabs.querySelectorAll('[data-settings-tab]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.settingsTab === category)));
      fields.forEach((field) => { field.hidden = field.dataset.settingsCategory !== category; });
    };
    tabs.addEventListener('click', (event) => {
      const tab = event.target.closest('[data-settings-tab]');
      if (tab) select(tab.dataset.settingsTab);
    });
    form.addEventListener('input', () => { form.classList.add('is-dirty'); });
    select('event');
  }

  async function api(path, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    const mutating = !['GET', 'HEAD'].includes(method);
    const response = await fetch(adminPath(path), { credentials: 'same-origin', cache: 'no-store', ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(mutating ? { 'X-CSRF-Token': csrfToken } : {}), ...options.headers } });
    if (response.status === 401) window.dispatchEvent(new Event('manager-session-expired'));
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || 'Permintaan gagal.');
    return response.json();
  }

  function cell(value) {
    const td = document.createElement('td');
    td.textContent = value == null || value === '' ? '—' : String(value);
    return td;
  }
  function makeTable(headers, rows) {
    const table = document.createElement('table');
    const head = document.createElement('thead');
    const tr = document.createElement('tr');
    headers.forEach((label) => { const th = document.createElement('th'); th.textContent = label; tr.append(th); });
    head.append(tr);
    const body = document.createElement('tbody');
    rows.forEach((row) => { [...row.cells].forEach((td, index) => { td.dataset.label = headers[index] || ''; }); body.append(row); });
    table.append(head, body);
    return table;
  }
  let dateFormatter;
  try {
    dateFormatter = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Makassar' });
  } catch {
    dateFormatter = new Intl.DateTimeFormat('id-ID', {
      day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Makassar'
    });
  }
  const date = (value) => value ? dateFormatter.format(new Date(value)) + ' WITA' : '—';

  async function loadOverview() {
    const box = $('#dashboard-stats');
    const status = $('#dashboard-status');
    const retry = $('#dashboard-retry');
    status.textContent = 'Memuat statistik dan jadwal acara dari CMS published…';
    retry.hidden = true;
    try {
      const stats = await api('/api/admin/dashboard');
      renderAdminCountdown(stats.event);
      const fields = [['Undangan terdaftar', stats.invitations], ['URL ditandai terkirim', stats.distribution_sent], ['Belum ditandai terkirim', stats.distribution_not_sent], ['Total orang hadir', stats.attending], ['RSVP hadir', stats.attending_responses], ['Tidak hadir', stats.not_attending],
        ['Belum konfirmasi', stats.unconfirmed], ['Konfirmasi', `${stats.confirmationPercent}%`], ['Total ucapan', stats.messages],
        ['Published', stats.published], ['Pending', stats.pending], ['Hidden', stats.hidden], ['Rejected', stats.rejected],
        ['Deleted', stats.deleted], ['Mode publikasi', stats.publication_mode]];
      box.replaceChildren(...fields.map(([label, value]) => {
        const item = document.createElement('div');
        const text = document.createElement('span'); text.textContent = label;
        const number = document.createElement('strong'); number.textContent = String(value);
        item.append(text, number); return item;
      }));
      status.textContent = 'Statistik dashboard berhasil diperbarui.';
    } catch (error) {
      renderAdminCountdownError();
      status.textContent = `Statistik dashboard gagal dimuat: ${error.message}`;
      retry.hidden = false;
    }
  }

  const checkpoints = [
    ['2026-12-09', '2026-12-11', 'Penyebaran Undangan', 'Periode efektif penyebaran undangan.'],
    ['2026-12-14', '2026-12-15', 'Follow-up Pertama', 'Pelaksanaan follow-up pertama kepada penerima undangan.'],
    ['2026-12-21', '2026-12-22', 'Follow-up Kedua', 'Pelaksanaan follow-up kedua kepada penerima undangan.'],
    ['2026-12-25', '2026-12-25', 'Keputusan Final Peserta Eksternal', 'Finalisasi peserta eksternal.'],
    ['2026-12-25', '2026-12-25', 'Evaluasi Penambahan Peserta InsanKU', 'Pembahasan penambahan peserta dari InsanKU apabila jumlah peserta belum memadai.']
  ];
  function witaDateKey(timestamp = Date.now()) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(timestamp));
    const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${value.year}-${value.month}-${value.day}`;
  }
  function renderAdminCountdown(event) {
    const description = $('#admin-countdown-event');
    if (!description) return;
    dashboardEvent = event;
    dashboardEventState = 'ready';
    description.textContent = event?.name ? `${event.name} · ${event.date || ''} WITA` : 'Jadwal acara belum tersedia pada CMS published.';
    updateAdminCountdownClock();
  }
  function renderAdminCountdownError() {
    dashboardEvent = null;
    dashboardEventState = 'error';
    const description = $('#admin-countdown-event');
    if (description) description.textContent = 'Jadwal acara gagal dimuat. Coba muat ulang dashboard.';
    updateAdminCountdownClock();
  }
  function renderAdminCheckpoints() {
    const list = $('#admin-checkpoint-list');
    if (!list) return;
    const today = witaDateKey(); const formatter = new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Asia/Makassar' });
    renderedCheckpointDate = today;
    list.replaceChildren(...checkpoints.map(([start, end, title, detail]) => {
      const state = today < start ? 'upcoming' : today > end ? 'past' : 'current'; const item = document.createElement('article'); item.className = `checkpoint-item checkpoint-${state}`;
      const marker = document.createElement('span'); marker.className = 'checkpoint-marker'; marker.setAttribute('aria-hidden', 'true');
      const content = document.createElement('div'); content.className = 'checkpoint-content'; const range = document.createElement('time'); range.className = 'checkpoint-date';
      const startDate = new Date(`${start}T12:00:00+08:00`); const endDate = new Date(`${end}T12:00:00+08:00`);
      range.textContent = start === end ? formatter.format(startDate) : `${formatter.format(startDate)} – ${formatter.format(endDate)}`;
      const badge = document.createElement('span'); badge.className = 'checkpoint-state'; badge.textContent = state === 'upcoming' ? 'Mendatang' : state === 'current' ? 'Sedang berlangsung' : 'Periode berlalu';
      const heading = document.createElement('h3'); heading.textContent = title; const copy = document.createElement('p'); copy.textContent = detail;
      content.append(range, badge, heading, copy); item.append(marker, content); return item;
    }));
  }
  function updateAdminCountdownClock() {
    const clock = $('#admin-countdown-clock'); if (!clock) return;
    if (dashboardEventState === 'loading') { clock.replaceChildren(Object.assign(document.createElement('p'), { className: 'admin-countdown-empty', textContent: 'Memuat waktu acara…' })); return; }
    if (dashboardEventState === 'error') { clock.replaceChildren(Object.assign(document.createElement('p'), { className: 'admin-countdown-empty', textContent: 'Jadwal gagal dimuat.' })); return; }
    const target = dashboardEvent?.countdownTarget || (dashboardEvent?.date ? `${dashboardEvent.date}T${dashboardEvent.startTime || '00:00'}:00+08:00` : '');
    const targetTime = target ? Date.parse(target) : NaN;
    if (!Number.isFinite(targetTime)) { clock.replaceChildren(Object.assign(document.createElement('p'), { className: 'admin-countdown-empty', textContent: 'Waktu acara belum ditentukan.' })); return; }
    const seconds = Math.max(0, Math.floor((targetTime - Date.now()) / 1000));
    const values = [['Hari', Math.floor(seconds / 86400)], ['Jam', Math.floor(seconds / 3600) % 24], ['Menit', Math.floor(seconds / 60) % 60], ['Detik', seconds % 60]];
    clock.replaceChildren(...values.map(([label, value]) => { const unit = document.createElement('div'); unit.className = 'admin-countdown-unit'; const number = document.createElement('strong'); number.textContent = String(value).padStart(2, '0'); const caption = document.createElement('span'); caption.textContent = label; unit.append(number, caption); return unit; }));
  }
  window.setInterval(() => {
    if (witaDateKey() !== renderedCheckpointDate) renderAdminCheckpoints();
    const clock = $('#admin-countdown-clock'); if (!clock || $('#dashboard-overview').hidden) return;
    updateAdminCountdownClock();
  }, 1000);

  async function loadRsvp() {
    const version = beginRequest('rsvp');
    const box = $('#dashboard-rsvp-list'); box.textContent = 'Memuat RSVP…';
    try {
      const params = new URLSearchParams({ page: String(rsvpPage), status: $('#rsvp-filter').value, pic: $('#rsvp-pic-filter').value, search: $('#rsvp-search').value, sort: $('#rsvp-sort').value });
      const [{ responses, duplicateGuestCount = 0, stats = {} }, { pics }] = await Promise.all([api(`/api/admin/rsvp?${params}`), api('/api/admin/distribution/pics')]);
      if (!isLatestRequest('rsvp', version)) return;
      $('#rsvp-stats').replaceChildren(...[
        ['Hadir', Number(stats.attending_responses || 0)],
        ['Tidak Hadir', Number(stats.not_attending || 0)],
        ['Belum Konfirmasi', Number(stats.unconfirmed || 0)],
        ['Total Jumlah Kehadiran', `${Number(stats.total_attending_guests || 0)} orang`]
      ].map(([label, value]) => {
        const item = document.createElement('div');
        const title = document.createElement('span'); title.textContent = label;
        const count = document.createElement('strong'); count.textContent = String(value);
        item.append(title, count);
        return item;
      }));
      const picFilter = $('#rsvp-pic-filter');
      const selectedPic = picFilter.value;
      picFilter.replaceChildren(new Option('Semua PIC', 'all'), new Option('Belum Ditugaskan', 'unassigned'), ...pics.map((pic) => new Option(`${pic.pic_name}${pic.is_active ? '' : ' (nonaktif)'}`, pic.id)));
      picFilter.value = [...picFilter.options].some((option) => option.value === selectedPic) ? selectedPic : 'all';
      let duplicateReport = $('#rsvp-duplicate-report');
      if (!duplicateReport) { duplicateReport = document.createElement('p'); duplicateReport.id = 'rsvp-duplicate-report'; duplicateReport.className = 'field-note'; box.before(duplicateReport); }
      duplicateReport.textContent = duplicateGuestCount ? `Pemeriksaan read-only: ${duplicateGuestCount} undangan memiliki beberapa RSVP historis. Data tidak diubah.` : 'Pemeriksaan read-only: tidak ada undangan dengan beberapa RSVP historis.';
      const rows = responses.map((item) => {
        const tr = document.createElement('tr');
        tr.append(cell(item.guest_id || 'Langsung'), cell(item.guest_name), cell(item.distribution_pic || 'Belum Ditugaskan'), cell(item.attendance_status || 'Belum konfirmasi'), cell(item.guest_count ?? '—'), cell(item.invitation_source === 'personal' ? 'Personal' : 'Langsung'), cell(date(item.updated_at)), cell(item.message_count), cell(item.invitation_status || '—'));
        return tr;
      });
      box.replaceChildren(makeTable(['ID', 'Nama pengisi', 'PIC', 'Kehadiran', 'Jumlah kehadiran', 'Sumber', 'Terakhir', 'Ucapan', 'Undangan'], rows));
      if (!rows.length) box.textContent = 'Tidak ada RSVP yang cocok dengan pencarian dan filter.';
      $('#rsvp-page-summary').textContent = `Halaman ${rsvpPage} · ${responses.length} data`;
      $('#rsvp-prev').hidden = rsvpPage === 1;
      $('#rsvp-next').hidden = responses.length < 25;
      $('#rsvp-pagination').hidden = !rows.length && rsvpPage === 1;
    } catch (error) { if (isLatestRequest('rsvp', version)) { box.textContent = error.message; $('#rsvp-pagination').hidden = true; } }
  }

  async function loadGuests() {
    const version = beginRequest('guests');
    const box = $('#registered-guests-list'); box.textContent = 'Memuat daftar tamu…';
    try {
      const params = new URLSearchParams({ page: String(guestPage), search: $('#registered-search').value });
      const { guests } = await api(`/api/admin/guests?${params}`);
      if (!isLatestRequest('guests', version)) return;
      const rows = guests.map((item) => {
        const tr = document.createElement('tr');
        tr.append(cell(item.guest_id), cell(item.guest_name), cell(item.phone_number ? `+${item.phone_number}` : '—'), cell(item.invitation_status), cell(item.attendance_status || 'Belum konfirmasi'), cell(date(item.created_at)));
        return tr;
      });
      const table = makeTable(['ID', 'Nama', 'No. WhatsApp', 'Undangan', 'RSVP', 'Dibuat'], rows);
      table.tHead.rows[0].insertCell(0).append(Object.assign(document.createElement('input'), { type: 'checkbox', ariaLabel: 'Pilih semua tamu pada halaman' }));
      table.tHead.rows[0].insertCell(-1).textContent = 'Aksi';
      guests.forEach((item, index) => {
        const tr = table.tBodies[0].rows[index];
        const selectCell = tr.insertCell(0); const select = document.createElement('input'); select.type = 'checkbox'; select.dataset.guestUuid = item.id; select.setAttribute('aria-label', `Pilih ${item.guest_name}`); selectCell.append(select);
        const actionCell = tr.insertCell(-1); const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'table-action button-danger'; remove.textContent = 'Hapus'; remove.addEventListener('click', () => { void voidGuestRows([item.id], `${item.guest_name} (${item.guest_id})`); }); actionCell.append(remove);
        [...tr.cells].forEach((td, cellIndex) => { td.dataset.label = ['', 'ID', 'Nama', 'No. WhatsApp', 'Undangan', 'RSVP', 'Dibuat', 'Aksi'][cellIndex]; });
        [...tr.cells].forEach((td, cellIndex) => { td.dataset.label = ['', 'ID', 'Nama', 'No. WhatsApp', 'Undangan', 'RSVP', 'Dibuat', 'Aksi'][cellIndex]; });
      });
      table.tHead.rows[0].cells[0].firstElementChild.addEventListener('change', (event) => { box.querySelectorAll('[data-guest-uuid]').forEach((input) => { input.checked = event.currentTarget.checked; }); updateGuestSelection(); });
      box.replaceChildren(table);
      if (!guests.length) box.textContent = 'Tidak ada tamu yang cocok dengan pencarian.';
      $('#registered-next').disabled = guests.length < 25;
    } catch (error) { if (isLatestRequest('guests', version)) box.textContent = error.message; }
  }

  async function loadDistribution() {
    const version = beginRequest('distribution');
    const box = $('#distribution-list'); box.textContent = 'Memuat distribusi undangan…';
    try {
      const params = new URLSearchParams({ page: String(distributionPage), pic: $('#distribution-pic-filter').value, status: $('#distribution-status-filter').value, search: $('#distribution-search').value.trim() });
      const data = await api(`/api/admin/distribution?${params}`);
      if (!isLatestRequest('distribution', version)) return;
      const stats = data.stats;
      $('#distribution-stats').replaceChildren(...[['Total undangan', stats.total], ['Sudah dikirim', stats.sent], ['Belum dikirim', stats.not_sent], ['Progress', `${stats.total ? Math.round(100 * stats.sent / stats.total) : 0}%`]].map(([label, value]) => {
        const item = document.createElement('div'); const title = document.createElement('span'); title.textContent = label; const numberEl = document.createElement('strong'); numberEl.textContent = String(value); item.append(title, numberEl); return item;
      }));
      distributionPics = data.pics || [];
      const picFilter = $('#distribution-pic-filter');
      const oldValue = picFilter.value;
      picFilter.replaceChildren(new Option('Semua PIC', 'all'), new Option('Belum Ditugaskan', 'unassigned'), ...distributionPics.map((pic) => new Option(`${pic.pic_name}${pic.is_active ? '' : ' (nonaktif)'}`, pic.id)));
      picFilter.value = [...picFilter.options].some((option) => option.value === oldValue) ? oldValue : 'all';
      const rows = data.invitations.map((item) => {
        const tr = document.createElement('tr');
        const company = document.createElement('td'); const name = document.createElement('strong'); name.textContent = item.guest_name; const guestId = document.createElement('small'); guestId.textContent = item.guest_id; company.append(name, document.createElement('br'), guestId);
        const contact = cell(item.phone_number ? `+${item.phone_number}` : '—'); const pic = cell(item.distribution_pic || 'Belum Ditugaskan');
        const statusCell = cell(item.distribution_status === 'sent' ? `Terkirim · ${date(item.distribution_sent_at)}` : 'Belum dikirim');
        const actions = document.createElement('td');
        const actionButton = (label, handler, disabled = false) => { const button = document.createElement('button'); button.type = 'button'; button.className = 'table-action'; button.textContent = label; button.disabled = disabled; button.addEventListener('click', () => { void handler(item, button); }); actions.append(button); };
        actionButton('Edit', editDistributionContact);
        actionButton('Preview Caption', (guest) => showDistributionCaption(guest));
        actionButton('Salin Caption', copyDistributionCaption, !item.caption);
        actionButton('Salin URL', (guest) => copyDistributionUrl(guest, $('#distribution-status')), !item.invitation_url);
        actionButton('Bagikan WhatsApp', (guest) => shareDistribution(guest), !item.share_url);
        actionButton(item.distribution_status === 'sent' ? 'Batalkan Terkirim' : 'Tandai Terkirim', (guest) => setDistributionSent(guest, item.distribution_status !== 'sent'));
        tr.append(company, contact, pic, statusCell, actions); return tr;
      });
      const table = makeTable(['Nama Perusahaan', 'No Telp', 'PIC', 'Status Pengiriman', 'Aksi'], rows);
      table.classList.add('distribution-table');
      box.replaceChildren(table);
      if (!rows.length) box.textContent = 'Tidak ada undangan sesuai filter.';
      $('#distribution-next-page').disabled = distributionPage * data.limit >= data.total;
      renderDistributionPics();
    } catch (error) { if (isLatestRequest('distribution', version)) box.textContent = error.message; }
  }

  function renderDistributionPics() {
    const rows = distributionPics.map((pic) => {
      const tr = document.createElement('tr');
      const name = document.createElement('td'); name.textContent = pic.pic_name;
      const status = document.createElement('td'); status.textContent = pic.is_active ? 'Aktif' : 'Nonaktif';
      const assigned = document.createElement('td'); assigned.textContent = String(pic.total);
      const sent = document.createElement('td'); sent.textContent = String(pic.sent);
      const pending = document.createElement('td'); pending.textContent = String(pic.not_sent);
      const progress = document.createElement('td'); progress.textContent = `${pic.progress}%`;
      const actions = document.createElement('td');
      const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'table-action'; edit.textContent = 'Edit nama';
      edit.addEventListener('click', async () => {
        const value = window.prompt('Nama PIC:', pic.pic_name); if (value === null) return;
        try { await api(`/api/admin/distribution/pics/${pic.id}`, { method: 'PATCH', body: JSON.stringify({ name: value }) }); await loadDistribution(); }
        catch (error) { $('#distribution-pic-master-status').textContent = error.message; }
      });
      const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'table-action'; toggle.textContent = pic.is_active ? 'Nonaktifkan' : 'Aktifkan kembali';
      toggle.addEventListener('click', async () => {
        try { await api(`/api/admin/distribution/pics/${pic.id}`, { method: 'PATCH', body: JSON.stringify({ active: !pic.is_active }) }); await loadDistribution(); }
        catch (error) { $('#distribution-pic-master-status').textContent = error.message; }
      });
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'table-action table-action-danger'; remove.textContent = 'Hapus';
      remove.title = pic.total ? 'PIC yang memiliki undangan hanya dapat dinonaktifkan.' : 'Hapus PIC tanpa undangan.';
      remove.disabled = pic.total > 0;
      remove.addEventListener('click', async () => {
        if (!window.confirm(`Hapus PIC ${pic.pic_name} secara permanen? PIC yang memiliki riwayat undangan harus dinonaktifkan.`)) return;
        remove.disabled = true;
        try {
          await api(`/api/admin/distribution/pics/${pic.id}`, { method: 'DELETE', body: '{}' });
          $('#distribution-pic-master-status').textContent = `PIC ${pic.pic_name} dihapus.`;
          await loadDistribution();
        } catch (error) { $('#distribution-pic-master-status').textContent = error.message; remove.disabled = pic.total > 0; }
      });
      actions.append(edit, toggle, remove); tr.append(name, status, assigned, sent, pending, progress, actions); return tr;
    });
    const box = $('#distribution-pic-master-list');
    box.replaceChildren(rows.length ? makeTable(['PIC', 'Status', 'Undangan', 'Terkirim', 'Belum dikirim', 'Progress', 'Aksi'], rows) : document.createTextNode('Belum ada PIC terdaftar.'));
  }

  function showDistributionCaption(item) {
    selectedCaption = item;
    $('#whatsapp-caption-warning').textContent = item.warning || `Caption untuk ${item.guest_name}.`;
    $('#whatsapp-caption-body').textContent = item.caption || '';
    $('#whatsapp-caption-body').hidden = !item.caption;
    $('#whatsapp-caption-copy').disabled = !item.caption;
    $('#whatsapp-caption-share').disabled = !item.share_url;
    $('#whatsapp-caption-share').dataset.phone = item.phone_number || '';
    $('#whatsapp-caption-fallback').hidden = !item.caption;
    $('#whatsapp-caption-dialog').showModal();
  }
  async function shareDistribution(item) {
    if (whatsappWindow?.closed) whatsappWindow = null;
    try {
      const target = createWhatsAppShareUrl(item.phone_number, item.caption);
      if (whatsappWindow) whatsappWindow.location.replace(target);
      else whatsappWindow = window.open(target, 'infinity8-whatsapp');
      if (!whatsappWindow) { $('#distribution-status').textContent = 'Browser memblokir tab WhatsApp. Izinkan pop-up lalu coba lagi.'; return false; }
      whatsappWindow.opener = null;
      const marked = await markDistributionActivity(item, 'whatsapp_open', $('#distribution-status'));
      if (marked) $('#distribution-status').textContent = `Chat WhatsApp dibuka untuk ${item.guest_name}. Tidak ada pesan yang dikirim otomatis.`;
      return true;
    } catch (error) { $('#distribution-status').textContent = `Chat WhatsApp gagal dibuka: ${error.message}`; return false; }
  }
  async function copyDistributionUrl(item, statusElement) {
    try {
      await copyText(item.invitation_url || '');
      await markDistributionActivity(item, 'copy_url', statusElement, false);
      statusElement.textContent = `URL undangan ${item.guest_name} berhasil disalin. Status ditandai Terkirim sebagai penanda operasional internal.`;
    } catch (error) {
      statusElement.textContent = error.message === 'Clipboard tidak tersedia.' ? 'URL gagal disalin; status undangan tidak diubah.' : `URL disalin, tetapi status belum tersimpan: ${error.message}`;
    }
  }
  async function copyDistributionCaption(item, button) {
    const status = $('#distribution-status');
    try {
      await copyText(item.caption || '');
    } catch (error) {
      status.textContent = 'Caption gagal disalin; status undangan tidak diubah.';
      return;
    }
    try {
      await markDistributionActivity(item, 'copy_caption', status, false);
      status.textContent = 'Caption berhasil disalin. Undangan otomatis ditandai Terkirim.';
    } catch (error) {
      status.textContent = `Caption berhasil disalin, tetapi status Terkirim gagal disimpan: ${error.message}`;
    }
  }
  async function markDistributionActivity(item, source, statusElement, showFailure = true) {
    try {
      await api('/api/admin/distribution/status', { method: 'PATCH', body: JSON.stringify({ ids: [item.id], sent: true, source }) });
      await Promise.all([loadDistribution(), loadOverview()]);
      return true;
    } catch (error) {
      if (showFailure && statusElement) statusElement.textContent = `${source === 'copy_caption' ? 'Caption berhasil disalin' : 'Chat WhatsApp terbuka'}, tetapi status Terkirim belum tersimpan: ${error.message}`;
      if (!showFailure) throw error;
      return false;
    }
  }
  async function setDistributionSent(item, sent) {
    const question = sent ? `Konfirmasi pesan undangan ${item.guest_name} sudah benar-benar dikirim?` : `Batalkan status terkirim untuk ${item.guest_name}?`;
    if (!window.confirm(question)) return;
    try { await api('/api/admin/distribution/status', { method: 'PATCH', body: JSON.stringify({ ids: [item.id], sent }) }); await loadDistribution(); }
    catch (error) { $('#distribution-status').textContent = error.message; }
  }
  function editDistributionContact(item) {
    const dialog = $('#short-link-edit-dialog'); const fields = $('#short-link-edit-fields'); fields.replaceChildren();
    $('#short-link-edit-title').textContent = `Distribusi · ${item.guest_name}`;
    for (const [name, labelText, value, maxLength] of [['phoneNumber', 'No Telp WhatsApp', item.phone_number ? `+${item.phone_number}` : '', 18]]) {
      const label = document.createElement('label'); label.textContent = labelText; const input = document.createElement('input'); input.name = name; input.value = value; input.maxLength = maxLength; if (name === 'phoneNumber') input.inputMode = 'tel'; label.append(input); fields.append(label);
    }
    const picLabel = document.createElement('label'); picLabel.textContent = 'PIC distribusi internal';
    const picSelect = document.createElement('select'); picSelect.name = 'picId';
    picSelect.append(new Option('Belum Ditugaskan', ''), ...distributionPics.filter((pic) => pic.is_active || pic.id === item.distribution_pic_id).map((pic) => new Option(`${pic.pic_name}${pic.is_active ? '' : ' (nonaktif)'}`, pic.id)));
    picSelect.value = item.distribution_pic_id || ''; picLabel.append(picSelect); fields.append(picLabel);
    const note = document.createElement('p'); note.className = 'field-note'; note.textContent = 'Mengubah nomor atau PIC tidak mengubah URL personal.'; fields.append(note);
    dialog.dataset.mode = 'distribution'; dialog.dataset.guestUuid = item.id; $('#short-link-edit-status').textContent = ''; dialog.showModal();
  }

  function updateGuestSelection() { $('#registered-delete-selected').disabled = !$('#registered-guests-list').querySelector('[data-guest-uuid]:checked'); }

  function witaParts(timestamp) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(timestamp));
    const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return { date: `${value.year}-${value.month}-${value.day}`, time: `${value.hour}:${value.minute}` };
  }

  function updateShortLinkSelection() {
    const selected = $('#short-links-list').querySelectorAll('[data-short-link-code]:checked').length;
    $('#short-links-selected-count').textContent = `(${number(selected)})`;
    $('#short-links-delete-count').textContent = `(${number(selected)})`;
    $('#short-links-extend-selected').disabled = selected === 0;
    $('#short-links-delete-selected').disabled = selected === 0;
    document.querySelectorAll('[data-caption-scope="selected"]').forEach((button) => { button.disabled = selected === 0; });
  }

  async function loadShortLinks() {
    const version = beginRequest('short-links');
    const box = $('#short-links-list');
    if (!box) return;
    box.textContent = 'Memuat URL undangan…';
    try {
      const params = new URLSearchParams({ page: String(shortLinkPage), search: $('#short-link-search').value });
      const { invitations, total } = await api(`/api/admin/short-links?${params}`);
      if (!isLatestRequest('short-links', version)) return;
      const rows = invitations.map((item) => {
        const tr = document.createElement('tr');
        const selection = document.createElement('td');
        const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.dataset.shortLinkCode = item.code; checkbox.dataset.shortLinkGuestId = item.guest_id; checkbox.dataset.shortLinkUuid = item.guest_uuid;
        checkbox.setAttribute('aria-label', `Pilih URL ${item.guest_id} ${item.guest_name}`); selection.append(checkbox);
        const expiryCell = document.createElement('td');
        const expiryButton = document.createElement('button'); expiryButton.type = 'button'; expiryButton.className = 'table-action'; expiryButton.textContent = 'Ubah Masa Berlaku'; expiryButton.addEventListener('click', () => openExpiryEditor(item)); expiryCell.append(expiryButton);
        const badge = document.createElement('span'); badge.className = `url-expiry-status url-expiry-status-${item.url_status}`; badge.textContent = item.url_status === 'active' ? 'Aktif' : 'Kedaluwarsa';
        const statusCell = document.createElement('td'); statusCell.append(badge, document.createElement('br'), document.createTextNode(date(item.expires_at)));
        const link = document.createElement('a'); link.href = item.invitation_url; link.textContent = new URL(item.invitation_url).pathname; link.title = item.invitation_url; link.target = '_blank'; link.rel = 'noopener noreferrer';
        const urlCell = document.createElement('td'); urlCell.className = 'short-link-url';
      const copyUrlButton = document.createElement('button'); copyUrlButton.type = 'button'; copyUrlButton.className = 'table-action'; copyUrlButton.textContent = 'Salin URL'; copyUrlButton.addEventListener('click', () => { void copyDistributionUrl({ ...item, id: item.guest_uuid }, $('#short-links-status')); });
        urlCell.append(link, copyUrlButton);
        const actions = document.createElement('td');
        const actionMenu = document.createElement('select'); actionMenu.className = 'short-link-action-menu'; actionMenu.setAttribute('aria-label', `Tindakan ${item.guest_name}`); actionMenu.add(new Option('Tindakan…', '')); actionMenu.add(new Option('Edit Nama', 'rename')); actionMenu.add(new Option('Ubah Masa Berlaku', 'expiry')); actionMenu.add(new Option('Hapus', 'delete'));
        actionMenu.addEventListener('change', async () => {
          const action = actionMenu.value; actionMenu.value = '';
          if (action === 'expiry') openExpiryEditor(item);
          else if (action === 'delete') await voidGuestRows([item.guest_uuid], `${item.guest_name} (${item.guest_id})`);
          else if (action === 'rename') await renameShortLinkGuest(item);
        });
        actions.append(actionMenu);
        const captionMenu = document.createElement('details'); captionMenu.className = 'caption-action-menu'; const captionToggle = document.createElement('summary'); captionToggle.textContent = 'Caption'; captionMenu.append(captionToggle);
        for (const [label, action] of [['Preview Caption', 'preview'], ['Salin Caption', 'copy'], ['Bagikan WhatsApp', 'share']]) {
          const button = document.createElement('button'); button.type = 'button'; button.className = 'table-action'; button.textContent = label;
          button.addEventListener('click', (event) => { void handleCaptionAction(item, action, event.currentTarget); });
          captionMenu.append(button);
        }
        actions.append(captionMenu);
        const identity = document.createElement('td'); identity.className = 'short-link-identity'; const name = document.createElement('strong'); name.textContent = item.guest_name; const meta = document.createElement('small'); meta.textContent = `${item.guest_id} · ${item.phone_number ? `+${item.phone_number}` : 'Tanpa nomor WhatsApp'}`; identity.append(name, meta);
        tr.append(selection, identity, urlCell, statusCell, expiryCell, actions);
        return tr;
      });
      const table = makeTable(['', 'Penerima · Kontak', 'URL Undangan', 'Status · Kedaluwarsa', 'Masa Berlaku', 'Caption WhatsApp'], rows);
      const selectAll = document.createElement('input'); selectAll.type = 'checkbox'; selectAll.setAttribute('aria-label', 'Pilih semua URL pada halaman');
      selectAll.addEventListener('change', () => { box.querySelectorAll('[data-short-link-code]').forEach((input) => { input.checked = selectAll.checked; }); updateShortLinkSelection(); });
      table.tHead.rows[0].cells[0].append(selectAll);
      box.replaceChildren(table);
      if (!rows.length) box.textContent = 'Belum ada short URL yang terdaftar.';
      $('#short-links-next').disabled = shortLinkPage * 25 >= total;
      updateShortLinkSelection();
    } catch (error) { if (isLatestRequest('short-links', version)) box.textContent = error.message; }
  }

  async function loadCaption(guestId = '') {
    if (guestId instanceof URLSearchParams) return api(`/api/admin/whatsapp-captions?${guestId}`);
    const query = new URLSearchParams(); if (guestId) query.set('guestId', guestId);
    return api(`/api/admin/whatsapp-captions${query.size ? `?${query}` : ''}`);
  }

  function openExpiryEditor(item) {
    const dialog = $('#short-link-edit-dialog');
    const fields = $('#short-link-edit-fields'); fields.replaceChildren();
    $('#short-link-edit-title').textContent = `Masa berlaku · ${item.guest_name}`;
    const dateLabel = document.createElement('label'); dateLabel.textContent = 'Tanggal kedaluwarsa (WITA)';
    const dateInput = document.createElement('input'); dateInput.name = 'date'; dateInput.type = 'date'; dateInput.required = true; dateInput.value = witaParts(new Date(item.expires_at).getTime()).date; dateLabel.append(dateInput);
    const timeLabel = document.createElement('label'); timeLabel.textContent = 'Jam kedaluwarsa (WITA)';
    const timeInput = document.createElement('input'); timeInput.name = 'time'; timeInput.type = 'time'; timeInput.required = true; timeInput.value = witaParts(new Date(item.expires_at).getTime()).time; timeLabel.append(timeInput);
    fields.append(dateLabel, timeLabel); $('#short-link-edit-status').textContent = '';
    dialog.dataset.mode = 'expiry'; dialog.dataset.code = item.code; dialog.showModal(); dateInput.focus();
  }

  async function voidGuestRows(ids, label) {
    const selected = [...new Set(ids.filter((id) => /^[0-9a-f-]{36}$/iu.test(String(id || ''))))];
    if (!selected.length) { $('#short-links-status').textContent = 'UUID penerima tidak tersedia. Perbarui daftar lalu coba lagi.'; return; }
    if (!window.confirm(`Nonaktifkan ${label}? URL dan alias tidak akan dapat dibuka lagi. Riwayat RSVP dan ucapan tetap disimpan.`)) return;
    const status = $('#short-links-status'); status.textContent = 'Menonaktifkan undangan…';
    try {
      const result = await api('/api/admin/guests/delete', { method: 'POST', body: JSON.stringify({ ids: selected }) });
      if (!result.deleted) throw new Error(result.error || 'Undangan tidak dapat dihapus.');
      status.textContent = `${number(result.deletedCount)} undangan berhasil dinonaktifkan; riwayat tetap tersimpan.`;
      shortLinkPage = 1;
      await Promise.all([loadShortLinks(), loadGuests(), loadOverview(), loadRsvp(), loadMessages(), loadInvitationExpirySummary()]);
    } catch (error) { status.textContent = error.message; }
  }

  async function renameShortLinkGuest(item) {
    const dialog = $('#short-link-edit-dialog'); const fields = $('#short-link-edit-fields'); fields.replaceChildren();
    $('#short-link-edit-title').textContent = `Edit penerima · ${item.guest_id}`;
    const label = document.createElement('label'); label.textContent = 'Nama penerima';
    const input = document.createElement('input'); input.name = 'guestName'; input.type = 'text'; input.maxLength = 240; input.required = true; input.value = item.guest_name; label.append(input); fields.append(label);
    const note = document.createElement('p'); note.className = 'field-note'; note.textContent = 'Slug akan mengikuti nama baru. URL lama tetap menjadi alias penerima yang sama.'; fields.append(note);
    dialog.dataset.mode = 'rename'; dialog.dataset.guestId = item.guest_id; dialog.dataset.code = item.code; dialog.dataset.phone = item.phone_number || '';
    $('#short-link-edit-status').textContent = ''; dialog.showModal(); input.focus();
  }

  async function handleCaptionAction(item, action, button) {
    const popup = action === 'share' ? (whatsappWindow?.closed ? (whatsappWindow = null) : whatsappWindow) || (whatsappWindow = window.open('about:blank', 'infinity8-whatsapp')) : null;
    if (action === 'share' && !popup) { $('#short-links-status').textContent = 'Browser memblokir tab WhatsApp. Gunakan Salin Caption & Buka Chat Tujuan dari preview.'; return; }
    if (popup) popup.opener = null;
    button.disabled = true;
    try {
      const result = await loadCaption(item.guest_id);
      const invitation = result.invitations[0];
      if (!invitation) throw new Error('Data undangan tidak ditemukan.');
      selectedCaption = { ...invitation, id: item.guest_uuid, guest_id: item.guest_id };
      if (action === 'preview') {
        $('#whatsapp-caption-warning').textContent = invitation.warning || `Caption untuk ${invitation.guest_name}.`;
        $('#whatsapp-caption-body').textContent = invitation.caption || '';
        $('#whatsapp-caption-body').hidden = !invitation.caption;
        $('#whatsapp-caption-copy').disabled = !invitation.caption;
        $('#whatsapp-caption-share').disabled = !invitation.share_url;
        $('#whatsapp-caption-share').dataset.phone = invitation.phone_number || '';
        $('#whatsapp-caption-fallback').hidden = !invitation.caption;
        $('#whatsapp-caption-dialog').showModal();
      } else if (!invitation.caption) {
        throw new Error(invitation.warning || 'URL undangan belum siap untuk dibagikan.');
      } else if (action === 'copy') {
        await copyText(invitation.caption);
        try {
          await markDistributionActivity({ id: item.guest_uuid, guest_name: invitation.guest_name }, 'copy_caption', $('#short-links-status'), false);
          $('#short-links-status').textContent = 'Caption berhasil disalin. Undangan otomatis ditandai Terkirim.';
        } catch (error) { $('#short-links-status').textContent = `Caption berhasil disalin, tetapi status Terkirim gagal disimpan: ${error.message}`; }
      } else {
        popup.location.replace(createWhatsAppShareUrl(invitation.phone_number, invitation.caption));
        const marked = await markDistributionActivity({ id: item.guest_uuid, guest_name: invitation.guest_name }, 'whatsapp_open', $('#short-links-status'));
        if (marked) $('#short-links-status').textContent = `Chat WhatsApp dibuka untuk ${invitation.guest_name}. Tidak ada pesan yang dikirim otomatis.`;
      }
    } catch (error) { $('#short-links-status').textContent = error.message; }
    finally { button.disabled = false; }
  }

  function buildWhatsAppUrl(phone, message = '') {
    const url = new URL('https://web.whatsapp.com/send');
    const params = new URLSearchParams();
    if (phone) params.set('phone', phone);
    if (message) params.set('text', message);
    url.search = params.toString();
    return url.toString();
  }

  function createWhatsAppShareUrl(phone, caption) {
    return buildWhatsAppUrl(phone, caption);
  }

  async function copyText(value) {
    try { await navigator.clipboard.writeText(value); }
    catch {
      const input = document.createElement('textarea'); input.value = value; input.readOnly = true; input.style.position = 'fixed'; input.style.opacity = '0';
      document.body.append(input); input.select(); const copied = document.execCommand('copy'); input.remove();
      if (!copied) throw new Error('Browser tidak mengizinkan clipboard. Salin teks secara manual.');
    }
  }

  async function loadInvitationExpirySummary() {
    try {
      const summary = await api('/api/admin/invitation-expiry/summary');
      $('#invitation-expiry-date').value = summary.date;
      $('#invitation-expiry-time').value = summary.time;
      $('#invitation-expiry-impact').dataset.existingUrlCount = String(summary.existingUrlCount);
      updateInvitationExpiryImpact();
    } catch (error) { $('#invitation-expiry-impact').textContent = `Ringkasan masa berlaku tidak dapat dimuat: ${error.message}`; }
  }

  function updateInvitationExpiryImpact() {
    const count = number($('#invitation-expiry-impact').dataset.existingUrlCount || 0);
    const scope = document.querySelector('[name="invitation-expiry-scope"]:checked')?.value || 'all';
    $('#invitation-expiry-impact').textContent = scope === 'all'
      ? `${count} URL terdaftar akan diperbarui dan masa berlaku ini menjadi default untuk URL baru.`
      : `0 URL terdaftar berubah; masa berlaku ini menjadi default untuk URL baru.`;
  }

  async function updateMessage(id, status) {
    if (['deleted', 'rejected'].includes(status) && !window.confirm(`Ubah status ucapan menjadi ${status}?`)) return;
    try {
      const path = status === 'deleted' ? `/api/admin/guestbook/messages/${id}` : status === 'pending'
        ? `/api/admin/guestbook/messages/${id}/restore` : `/api/admin/guestbook/messages/${id}/status`;
      await api(path, { method: status === 'deleted' ? 'DELETE' : status === 'pending' ? 'POST' : 'PATCH', body: JSON.stringify({ status }) });
      await loadMessages();
    } catch (error) { window.alert(error.message); }
  }

  async function loadMessages() {
    const version = beginRequest('messages');
    const box = $('#dashboard-message-list'); box.textContent = 'Memuat ucapan…';
    try {
      const params = new URLSearchParams({ page: String(messagePage), status: $('#message-filter').value, search: $('#message-search').value, sort: $('#message-sort').value });
      if ($('#message-from').value) params.set('from', $('#message-from').value);
      if ($('#message-to').value) params.set('to', $('#message-to').value);
      const { messages } = await api(`/api/admin/guestbook/messages?${params}`);
      if (!isLatestRequest('messages', version)) return;
      const rows = messages.map((item) => {
        const tr = document.createElement('tr');
        const selection = document.createElement('td');
        const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = item.id; checkbox.setAttribute('aria-label', `Pilih ucapan ${item.guest_name}`);
        if (item.status === 'deleted') checkbox.disabled = true;
        selection.append(checkbox);
        const actions = document.createElement('td');
        const choices = item.status === 'deleted' ? [['Pulihkan', 'pending']] :
          [['Setujui', 'published'], ['Sembunyikan', 'hidden'], ['Tolak', 'rejected'], ['Hapus', 'deleted']];
        choices.filter(([, status]) => status !== item.status).forEach(([label, status]) => {
          const button = document.createElement('button'); button.type = 'button'; button.className = 'table-action'; button.textContent = label;
          button.addEventListener('click', () => { void updateMessage(item.id, status); }); actions.append(button);
        });
        tr.append(selection, cell(item.guest_id), cell(item.guest_name), cell(item.message), cell(item.status), cell(date(item.created_at)), actions);
        return tr;
      });
      box.replaceChildren(makeTable(['Pilih', 'ID', 'Nama', 'Ucapan', 'Status', 'Waktu', 'Aksi'], rows));
      if (!messages.length) box.textContent = 'Tidak ada ucapan yang cocok dengan pencarian dan filter.';
      $('#message-next').disabled = messages.length < 25;
    } catch (error) { if (isLatestRequest('messages', version)) box.textContent = error.message; }
  }

  async function loadSettings() {
    try {
      const settings = await api('/api/admin/settings');
      const form = $('#dashboard-settings-form');
      for (const [key, value] of Object.entries(settings)) if (form.elements.namedItem(key)) form.elements.namedItem(key).value = value;
      $('#settings-status').textContent = '';
    } catch (error) { $('#settings-status').textContent = error.message; }
    await Promise.all([loadResetSummary(), loadInvitationExpirySummary()]);
  }

  const resetLabels = { guests: 'Tamu', invitation_short_links: 'Short URL', guest_token_claims: 'Klaim token lama', rsvp_responses: 'RSVP', rsvp_idempotency: 'Kunci idempotensi RSVP', direct_rsvp_idempotency: 'Kunci idempotensi RSVP umum', guestbook_messages: 'Ucapan & doa', personal_guestbook_messages: 'Ucapan personal' };
  const number = (value) => new Intl.NumberFormat('id-ID').format(Number(value || 0));

  async function loadResetSummary() {
    const box = $('#reset-data-summary');
    if (!box) return;
    resetSummary = null;
    box.textContent = 'Memuat jumlah data…';
    try {
      resetSummary = await api('/api/admin/reset-data/summary');
      const cards = [
        ['Undangan & URL', `${number(resetSummary.guests)} tamu · ${number(resetSummary.invitation_short_links)} URL`, `${number(resetSummary.guest_token_claims)} klaim token`],
        ['Konfirmasi RSVP', `${number(resetSummary.rsvp_responses)} RSVP`, `${number(resetSummary.personal_rsvp)} personal · ${number(resetSummary.general_rsvp)} umum`],
        ['Ucapan & Doa', `${number(resetSummary.guestbook_messages)} ucapan`, `${number(resetSummary.guestbook_pending)} pending · ${number(resetSummary.guestbook_published)} published`]
      ];
      box.replaceChildren(...cards.map(([label, value, note]) => {
        const card = document.createElement('div'); card.className = 'reset-summary-card';
        const title = document.createElement('span'); title.textContent = label;
        const count = document.createElement('strong'); count.textContent = value;
        const detail = document.createElement('small'); detail.textContent = note;
        card.append(title, count, detail); return card;
      }));
    } catch (error) { resetSummary = null; box.textContent = `Jumlah data tidak dapat dimuat: ${error.message}`; }
  }

  function resetCounts(scope) {
    const s = resetSummary || {};
    const keys = scope === 'invitations'
      ? ['guests', 'invitation_short_links', 'guest_token_claims', 'rsvp_responses', 'personal_guestbook_messages']
      : scope === 'rsvp' ? ['rsvp_responses']
        : scope === 'guestbook' ? ['guestbook_messages']
          : ['guests', 'invitation_short_links', 'guest_token_claims', 'rsvp_responses', 'guestbook_messages'];
    return keys.map((key) => [key, Number(scope === 'invitations' && key === 'rsvp_responses' ? s.personal_rsvp
      : scope === 'invitations' && key === 'guestbook_messages' ? s.personal_guestbook_messages : s[key] || 0)]);
  }

  function updateResetConfirmation() {
    const ready = resetRequiredExports.every((type) => resetExported.has(type))
      && $('#reset-export-confirm').checked && $('#reset-admin-password').value.length > 0
      && $('#reset-confirm-word').value === 'RESET';
    $('#reset-confirm-button').disabled = !ready;
  }

  async function openResetDialog(scope) {
    await loadResetSummary();
    if (!resetSummary) return;
    resetScope = scope;
    resetExported.clear();
    const config = {
      invitations: ['Reset Undangan & URL', ['guests', 'rsvp', 'messages'], 'RSVP personal dan ucapan yang terhubung ke tamu ikut dihapus. RSVP serta ucapan umum tanpa penerima tetap dipertahankan.'],
      rsvp: ['Reset Konfirmasi Kehadiran RSVP', ['rsvp'], 'RSVP personal dan umum serta kunci idempotensinya akan dihapus. Tamu, URL, dan ucapan tetap dipertahankan.'],
      guestbook: ['Reset Ucapan & Doa', ['messages'], 'Semua ucapan di setiap status, termasuk pending, published, hidden, rejected, dan deleted, akan dihapus. Data lain tetap dipertahankan.'],
      all: ['Reset Semua Data Acara', ['guests', 'rsvp', 'messages'], 'Seluruh tamu dan URL, RSVP personal dan umum, seluruh ucapan, token mapping, serta kunci idempotensi akan dihapus.']
    }[scope];
    $('#reset-dialog-title').textContent = config[0];
    $('#reset-dialog-scope').textContent = 'Jumlah aktual yang akan dihapus berdasarkan data saat ini:';
    const rows = resetCounts(scope);
    $('#reset-dialog-counts').replaceChildren(...rows.map(([key, count]) => {
      const row = document.createElement('div'); row.className = 'reset-count-row';
      const label = document.createElement('span'); label.textContent = resetLabels[key] || key;
      const value = document.createElement('strong'); value.textContent = number(count);
      row.append(label, value); return row;
    }));
    $('#reset-dialog-dependency').textContent = config[2];
    resetRequiredExports = config[1];
    $('#reset-export-confirm').checked = false;
    $('#reset-export-confirm').disabled = false;
    $('#reset-export-status').textContent = `Ekspor ${resetRequiredExports.length} kategori sebelum melanjutkan.`;
    document.querySelectorAll('[data-reset-export]').forEach((button) => { button.hidden = !resetRequiredExports.includes(button.dataset.resetExport); button.disabled = false; });
    $('#reset-admin-password').value = '';
    $('#reset-confirm-word').value = '';
    $('#reset-dialog-status').textContent = '';
    updateResetConfirmation();
    $('#reset-data-dialog').showModal();
  }

  async function exportBeforeReset(type, button) {
    button.disabled = true;
    $('#reset-export-status').textContent = `Mengunduh ekspor ${type}…`;
    try {
      const response = await fetch(adminPath(`/api/admin/export?type=${encodeURIComponent(type)}`), { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('Ekspor gagal.');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = `infinity8-${type}-pre-reset.csv`; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      resetExported.add(type);
      const remaining = resetRequiredExports.filter((item) => !resetExported.has(item));
      $('#reset-export-status').textContent = remaining.length ? `Ekspor tersimpan. Masih perlu: ${remaining.join(', ')}.` : 'Semua ekspor terkait selesai diunduh.';
      $('#reset-export-confirm').disabled = remaining.length > 0;
      updateResetConfirmation();
    } catch (error) { $('#reset-export-status').textContent = error.message; button.disabled = false; }
  }

  async function performReset() {
    const button = $('#reset-confirm-button');
    button.disabled = true;
    $('#reset-dialog-status').textContent = 'Memverifikasi dan menghapus dalam satu transaksi…';
    const payload = { category: resetScope, confirmation: $('#reset-confirm-word').value, password: $('#reset-admin-password').value };
    $('#reset-admin-password').value = '';
    try {
      const result = await api('/api/admin/reset-data', { method: 'POST', body: JSON.stringify(payload) });
      payload.password = '';
      $('#reset-data-dialog').close();
      const removed = Object.entries(result.deleted).map(([key, count]) => `${resetLabels[key] || key}: ${number(count)}`).join(' · ');
      $('#reset-data-status').textContent = `Reset berhasil. ${removed}`;
      $('#reset-data-status').dataset.state = 'success';
      resetSummary = null;
      await loadResetSummary();
      rsvpPage = 1; messagePage = 1; guestPage = 1; auditPage = 1;
      window.dispatchEvent(new CustomEvent('manager-data-reset', { detail: { category: resetScope } }));
      await Promise.all([loadOverview(), loadGuests(), loadRsvp(), loadMessages(), loadAudit()]);
    } catch (error) {
      payload.password = '';
      $('#reset-dialog-status').textContent = error.message;
      button.disabled = false;
    }
  }

  async function loadWebsiteContent() {
    setupWebsiteSettingsTabs();
    const status = $('#website-content-status');
    status.textContent = 'Memuat draft website…';
    try {
      const state = await api('/api/admin/website-content');
      websiteDraft = state.draft;
      whatsappDefaultTemplate = state.defaultWhatsAppTemplate || '';
      const form = $('#website-content-form');
      form.querySelectorAll('[data-content-path]').forEach((input) => {
        const value = readPath(websiteDraft, input.dataset.contentPath);
        if (input.type === 'checkbox') input.checked = value === true;
        else if (input.dataset.contentPath === 'event.countdownTarget') input.value = String(value || '').replace(/:00\+08:00$/u, '').replace(/\+08:00$/u, '');
        else input.value = value == null ? '' : String(value);
      });
      renderRundownEditor(websiteDraft.rundown || []);
      updateOverrideAgendaOptions(websiteDraft.rundown || [], websiteDraft.rundownOverride?.agendaId || '');
      renderGalleryEditor(websiteDraft.gallery || []);
      renderFooterLinks(websiteDraft.footer?.links || []);
      const integrity = $('#whatsapp-template-integrity');
      integrity.textContent = state.draftTemplateNeedsRepair || state.publishedTemplateNeedsRepair
        ? 'Template tersimpan terdeteksi mengandung karakter rusak. Isi belum diubah. Pulihkan template default secara manual, periksa, lalu Simpan Draft dan Publikasikan jika sudah sesuai.'
        : 'Encoding template tersimpan terverifikasi.';
      status.textContent = state.published_at ? `Versi publik terakhir: ${date(state.published_at)}.` : 'Belum ada konten website yang dipublikasikan.';
    } catch (error) { status.textContent = error.message; }
  }

  function readPath(root, path) { return path.split('.').reduce((value, key) => value?.[key], root); }
  function writePath(root, path, value) {
    const keys = path.split('.');
    const leaf = keys.pop();
    const target = keys.reduce((object, key) => object[key] ||= {}, root);
    target[leaf] = value;
  }
  function editorField(labelText, key, value, type = 'text', maxLength = 500) {
    const label = document.createElement('label'); label.textContent = labelText;
    const input = type === 'textarea' ? document.createElement('textarea') : document.createElement('input');
    if (type !== 'textarea') input.type = type;
    input.dataset.editorKey = key; input.maxLength = maxLength;
    if (type === 'checkbox') input.checked = value === true;
    else input.value = value == null ? '' : String(value);
    label.append(input); return label;
  }
  function editorSelectField(labelText, key, value, options) {
    const label = document.createElement('label'); label.textContent = labelText;
    const select = document.createElement('select'); select.dataset.editorKey = key;
    for (const [optionValue, optionLabel] of options) select.add(new Option(optionLabel, optionValue));
    select.value = options.some(([optionValue]) => optionValue === value) ? value : options[0][0];
    label.append(select); return label;
  }
  function renderRundownEditor(items) {
    const box = $('#website-rundown-editor'); box.replaceChildren();
    items.forEach((item, index) => {
      const card = document.createElement('fieldset'); card.className = 'content-editor-row';
      const legend = document.createElement('legend'); legend.textContent = `Agenda ${index + 1} · ${item.id || 'ID baru'}`;
      const grid = document.createElement('div'); grid.className = 'form-grid';
      const id = document.createElement('input'); id.type = 'hidden'; id.dataset.editorKey = 'id'; id.value = item.id || `agenda-${crypto.randomUUID()}`; grid.append(id);
      grid.append(editorField('Mulai', 'start', item.start, 'time'), editorField('Selesai', 'end', item.end, 'time'),
        editorField('Nama kegiatan', 'title', item.title, 'text', 180), editorField('Deskripsi', 'description', item.description, 'textarea'),
        editorField('Ikon (opsional)', 'icon', item.icon, 'text', 24), editorField('Tampilkan agenda', 'visible', item.visible !== false, 'checkbox'));
      const actions = document.createElement('div'); actions.className = 'toolbar';
      for (const [label, action, disabled] of [['Naik', 'up', index === 0], ['Turun', 'down', index === items.length - 1], ['Hapus agenda', 'remove', false]]) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'button button-secondary'; button.dataset.rowAction = action; button.dataset.rowIndex = String(index); button.textContent = label; button.disabled = disabled; actions.append(button);
      }
      card.append(legend, grid, actions); box.append(card);
    });
    const selected = $('[data-content-path="rundownOverride.agendaId"]').value;
    updateOverrideAgendaOptions(items, selected);
  }
  function updateOverrideAgendaOptions(items, selected = '') {
    const select = $('[data-content-path="rundownOverride.agendaId"]');
    const options = [new Option('Pilih agenda', ''), ...items.filter((item) => item.visible !== false).map((item) => new Option(`${item.start} · ${item.title || item.id}`, item.id))];
    select.replaceChildren(...options);
    select.value = selected;
  }
  function renderGalleryEditor(items) {
    const box = $('#website-gallery-editor'); box.replaceChildren();
    items.forEach((item, index) => {
      const card = document.createElement('fieldset'); card.className = 'content-editor-row';
      const legend = document.createElement('legend'); legend.textContent = `Video ${index + 1}`;
      const grid = document.createElement('div'); grid.className = 'form-grid';
      grid.append(editorField('Judul', 'title', item.title, 'text', 120), editorField('Deskripsi', 'description', item.description, 'textarea'),
        editorField('URL video', 'videoUrl', item.videoUrl, 'url', 2048), editorField('URL gambar', 'imageUrl', item.imageUrl, 'url', 2048),
        editorField('Thumbnail', 'thumbnail', item.thumbnail, 'url', 2048), editorSelectField('Orientasi video', 'orientation', item.orientation || 'auto', [['auto', 'Otomatis'], ['portrait', 'Portrait 9:16'], ['landscape', 'Landscape 16:9']]), editorField('Tampilkan video', 'visible', item.visible !== false, 'checkbox'));
      const preview = document.createElement('button'); preview.type = 'button'; preview.className = 'button button-secondary'; preview.dataset.rowAction = 'preview-gallery'; preview.dataset.rowIndex = String(index); preview.textContent = 'Preview video'; preview.disabled = !item.videoUrl;
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'button button-secondary'; remove.dataset.rowAction = 'remove-gallery'; remove.dataset.rowIndex = String(index); remove.textContent = 'Hapus video';
      const actions = document.createElement('div'); actions.className = 'toolbar'; actions.append(preview, remove);
      card.append(legend, grid, actions); box.append(card);
    });
  }
  function renderFooterLinks(items) {
    const box = $('#website-footer-links-editor'); box.replaceChildren();
    items.forEach((item, index) => {
      const row = document.createElement('fieldset'); row.className = 'content-editor-row';
      const legend = document.createElement('legend'); legend.textContent = `Tautan ${index + 1}`;
      const grid = document.createElement('div'); grid.className = 'form-grid';
      grid.append(editorField('Nama tautan', 'label', item.label, 'text', 60), editorField('URL HTTPS', 'url', item.url, 'url', 2048));
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'button button-secondary'; remove.dataset.rowAction = 'remove-footer'; remove.dataset.rowIndex = String(index); remove.textContent = 'Hapus tautan';
      row.append(legend, grid, remove); box.append(row);
    });
  }
  function readWebsiteDraft() {
    const content = structuredClone(websiteDraft || {});
    $('#website-content-form').querySelectorAll('[data-content-path]').forEach((input) => {
      let value = input.type === 'checkbox' ? input.checked : input.value.trim();
      if (input.dataset.contentPath === 'event.countdownTarget' && value) value = `${value}:00+08:00`;
      writePath(content, input.dataset.contentPath, value);
    });
    content.rundown = [...$('#website-rundown-editor').querySelectorAll('.content-editor-row')].map((card) => {
      const item = {};
      card.querySelectorAll('[data-editor-key]').forEach((input) => { item[input.dataset.editorKey] = input.type === 'checkbox' ? input.checked : input.value.trim(); });
      return item;
    });
    content.gallery = [...$('#website-gallery-editor').querySelectorAll('.content-editor-row')].map((card) => {
      const item = {};
      card.querySelectorAll('[data-editor-key]').forEach((input) => { item[input.dataset.editorKey] = input.type === 'checkbox' ? input.checked : input.value.trim(); });
      return item;
    });
    content.footer.links = [...$('#website-footer-links-editor').querySelectorAll('.content-editor-row')].map((card) => {
      const item = {};
      card.querySelectorAll('[data-editor-key]').forEach((input) => { item[input.dataset.editorKey] = input.value.trim(); });
      return item;
    });
    if (content.rundownOverride.mode === 'automatic') {
      content.rundownOverride.agendaId = '';
      content.rundownOverride.status = '';
    }
    return content;
  }

  $('#website-rundown-add').addEventListener('click', () => {
    const content = readWebsiteDraft();
    content.rundown.push({ id: `agenda-${crypto.randomUUID()}`, start: '08:00', end: '08:10', title: '', description: '', icon: '', visible: true });
    websiteDraft = content; renderRundownEditor(content.rundown);
  });
  $('#website-rundown-editor').addEventListener('click', (event) => {
    const button = event.target.closest('[data-row-action]'); if (!button) return;
    const content = readWebsiteDraft(); const index = Number(button.dataset.rowIndex);
    if (button.dataset.rowAction === 'remove') content.rundown.splice(index, 1);
    else { const next = index + (button.dataset.rowAction === 'up' ? -1 : 1); [content.rundown[index], content.rundown[next]] = [content.rundown[next], content.rundown[index]]; }
    websiteDraft = content; renderRundownEditor(content.rundown);
  });
  $('#website-gallery-add').addEventListener('click', () => {
    const content = readWebsiteDraft(); content.gallery.push({ title: '', description: '', videoUrl: '', imageUrl: '', thumbnail: '', orientation: 'auto', visible: true });
    websiteDraft = content; renderGalleryEditor(content.gallery);
  });
  $('#website-gallery-editor').addEventListener('click', (event) => {
    const button = event.target.closest('[data-row-action]'); if (!button) return;
    const index = Number(button.dataset.rowIndex);
    if (button.dataset.rowAction === 'preview-gallery') {
      const item = readWebsiteDraft().gallery[index];
      if (!item?.videoUrl) return;
      const dialog = $('#website-gallery-video-preview');
      const frame = $('#gallery-preview-frame');
      const player = $('#gallery-preview-player');
      const loading = $('#gallery-preview-loading');
      const external = $('#gallery-preview-external');
      const note = $('#gallery-preview-note');
      dialog.dataset.videoOrientation = ['portrait', 'landscape'].includes(item.orientation) ? item.orientation : 'auto';
      frame.removeAttribute('src'); frame.hidden = true;
      player.pause(); player.removeAttribute('src'); player.load(); player.hidden = true;
      loading.hidden = true; external.hidden = true; external.removeAttribute('href'); note.textContent = '';
      dialog.querySelector('#gallery-video-preview-title').textContent = item.title || `Video ${index + 1}`;
      const driveUrl = window.InvitationManagerCore.normalizeGoogleDriveVideoUrl(item.videoUrl);
      if (driveUrl) {
        const viewUrl = driveUrl.replace('/preview', '/view');
        frame.title = item.title || 'Preview video Google Drive';
        frame.hidden = false; loading.hidden = false; frame.src = driveUrl;
        galleryPreviewTimer = window.setTimeout(() => { galleryPreviewTimer = 0; loading.hidden = true; }, 12_000);
        external.href = viewUrl; external.textContent = 'Buka di Google Drive'; external.hidden = false;
      } else {
        let parsed;
        try { parsed = new URL(item.videoUrl); } catch { parsed = null; }
        const direct = parsed && parsed.protocol === 'https:' && parsed.hostname === 'infinity8.apotekku.com' && /\.(?:mp4|webm|ogg)(?:$|\?)/iu.test(item.videoUrl);
        if (direct) {
          player.hidden = false; loading.hidden = false; player.src = item.videoUrl; player.load();
          external.href = item.videoUrl; external.textContent = 'Buka video'; external.hidden = false;
        } else {
          note.textContent = 'Preview tertanam tersedia untuk Google Drive dan video langsung MP4, WebM, atau OGG dari domain resmi.';
          try {
            const parsedExternal = new URL(item.videoUrl);
            if (parsedExternal.protocol === 'https:' && ['youtube.com', 'www.youtube.com', 'youtu.be', 'vimeo.com', 'player.vimeo.com'].includes(parsedExternal.hostname)) {
              external.href = parsedExternal.toString(); external.textContent = 'Buka video'; external.hidden = false;
            }
          } catch { /* Invalid URL will be rejected when the draft is validated. */ }
        }
      }
      if (!dialog.open) dialog.showModal();
      return;
    }
    if (button.dataset.rowAction === 'remove-gallery') {
      const content = readWebsiteDraft(); content.gallery.splice(index, 1);
      websiteDraft = content; renderGalleryEditor(content.gallery);
    }
  });
  $('#website-gallery-editor').addEventListener('input', (event) => {
    if (event.target.dataset.editorKey !== 'videoUrl') return;
    const card = event.target.closest('.content-editor-row');
    card.querySelector('[data-row-action="preview-gallery"]').disabled = !event.target.value.trim();
  });
  const galleryPreviewDialog = $('#website-gallery-video-preview');
  let galleryPreviewTimer = 0;
  const clearGalleryPreview = () => {
    window.clearTimeout(galleryPreviewTimer); galleryPreviewTimer = 0;
    const player = $('#gallery-preview-player'); player.pause(); player.removeAttribute('src'); player.load(); player.hidden = true;
    const frame = $('#gallery-preview-frame'); frame.removeAttribute('src'); frame.hidden = true;
    $('#gallery-preview-loading').hidden = true;
    galleryPreviewDialog.dataset.videoOrientation = 'auto';
  };
  $('#gallery-preview-frame').addEventListener('load', () => {
    if (!$('#gallery-preview-frame').hasAttribute('src')) return;
    window.clearTimeout(galleryPreviewTimer); galleryPreviewTimer = 0;
    $('#gallery-preview-loading').hidden = true;
  });
  $('#gallery-preview-player').addEventListener('loadeddata', () => { $('#gallery-preview-loading').hidden = true; });
  $('#gallery-preview-player').addEventListener('error', () => { $('#gallery-preview-loading').hidden = true; $('#gallery-preview-note').textContent = 'Video tidak dapat dimuat. Periksa URL dan izin aksesnya.'; });
  galleryPreviewDialog.querySelector('[data-gallery-preview-close]').addEventListener('click', () => galleryPreviewDialog.close());
  galleryPreviewDialog.addEventListener('close', clearGalleryPreview);
  galleryPreviewDialog.addEventListener('click', (event) => { if (event.target === galleryPreviewDialog) galleryPreviewDialog.close(); });
  $('#website-footer-link-add').addEventListener('click', () => {
    const content = readWebsiteDraft(); content.footer.links.push({ label: '', url: '' });
    websiteDraft = content; renderFooterLinks(content.footer.links);
  });
  $('#website-footer-links-editor').addEventListener('click', (event) => {
    const button = event.target.closest('[data-row-action="remove-footer"]'); if (!button) return;
    const content = readWebsiteDraft(); content.footer.links.splice(Number(button.dataset.rowIndex), 1);
    websiteDraft = content; renderFooterLinks(content.footer.links);
  });
  $('#website-whatsapp-preview').addEventListener('click', () => {
    try {
      const content = readWebsiteDraft();
      const number = String(content.contact.whatsapp || '').replace(/\D/gu, '').replace(/^0/u, '62');
      if (!number) throw new Error('Masukkan nomor WhatsApp terlebih dahulu.');
      const url = buildWhatsAppUrl(number, content.contact.message || '');
      window.open(url, '_blank', 'noopener,noreferrer');
      $('#website-content-status').textContent = 'Pratinjau WhatsApp dibuka pada tab baru.';
    } catch (error) { $('#website-content-status').textContent = error.message; }
  });

  $('#whatsapp-template-preview').addEventListener('click', async () => {
    const output = $('#whatsapp-template-preview-output');
    try {
      const content = readWebsiteDraft();
      const { preview } = await api('/api/admin/whatsapp-captions/preview', { method: 'POST', body: JSON.stringify({ content }) });
      output.textContent = preview?.caption || `Template valid. ${preview?.warning || 'Belum ada data undangan untuk preview personal.'}`;
      output.hidden = false;
      $('#website-content-status').textContent = `Preview memakai template draft${preview ? ` dan data ${preview.guest_name}` : ''}.`;
    } catch (error) { $('#website-content-status').textContent = error.message; }
  });

  $('#whatsapp-template-restore').addEventListener('click', () => {
    if (!whatsappDefaultTemplate) { $('#website-content-status').textContent = 'Template default belum termuat.'; return; }
    if (!window.confirm('Isi editor dengan template WhatsApp default lengkap WO-065? Perubahan ini hanya mengisi editor; belum disimpan atau dipublikasikan.')) return;
    const editor = $('[data-content-path="whatsappInvitation.template"]');
    editor.value = whatsappDefaultTemplate;
    $('#website-content-form').classList.add('is-dirty');
    $('#whatsapp-template-integrity').textContent = 'Template default lengkap dimuat ke editor. Periksa, lalu pilih Simpan Draft dan Publikasikan untuk menerapkannya.';
    $('#website-content-status').textContent = 'Template di editor saja; versi published belum berubah.';
  });

  $('#website-content-save').addEventListener('click', async () => {
    const status = $('#website-content-status');
    try {
      status.textContent = 'Menyimpan draft…';
      await api('/api/admin/website-content', { method: 'PUT', body: JSON.stringify({ content: readWebsiteDraft() }) });
      status.textContent = 'Draft tersimpan.';
    } catch (error) { status.textContent = error.message; }
  });
  $('#website-content-preview').addEventListener('click', async () => {
    const status = $('#website-content-status');
    const dialog = $('#website-content-preview-dialog');
    try {
      const result = await api('/api/admin/website-content/preview', { method: 'POST', body: JSON.stringify({ content: readWebsiteDraft() }) });
      const content = result.preview;
      const logo = dialog.querySelector('[data-preview-logo]');
      logo.src = content.cover.logo ? adminPath(`/${content.cover.logo}`) : '';
      logo.hidden = !content.cover.logo || content.cover.logoVisible === false;
      dialog.querySelector('#website-content-preview-title').textContent = content.event.name || content.cover.theme || 'INFINITY 8';
      dialog.querySelector('[data-preview-theme]').textContent = [content.event.theme, content.cover.tagline || content.event.tagline].filter(Boolean).join(' · ');
      dialog.querySelector('[data-preview-description]').textContent = content.event.description || 'Deskripsi acara belum diisi.';
      dialog.querySelector('[data-preview-date]').textContent = [content.event.date, content.event.registrationTime && `Registrasi ${content.event.registrationTime} WITA`, content.event.startTime && `Mulai ${content.event.startTime} WITA`, content.event.endTime && `Selesai ${content.event.endTime} WITA`].filter(Boolean).join(' · ') || 'Informasi tanggal dan waktu belum diisi.';
      const agenda = dialog.querySelector('[data-preview-rundown]');
      agenda.replaceChildren(...content.rundown.filter((item) => item.visible).map((item) => { const li = document.createElement('li'); li.textContent = `${item.start}–${item.end} WITA · ${item.title}${item.description ? ` — ${item.description}` : ''}`; return li; }));
      dialog.querySelector('[data-preview-location]').textContent = content.location.venue || 'Venue belum diatur.';
      dialog.querySelector('[data-preview-address]').textContent = content.location.address || '';
      const directions = dialog.querySelector('[data-preview-directions]'); directions.href = content.location.mapsUrl || '#'; directions.hidden = !content.location.mapsUrl || !content.location.active;
      dialog.querySelector('[data-preview-contact]').textContent = content.contact.active && content.contact.whatsapp ? `${content.contact.name || 'Panitia'} · +${content.contact.whatsapp}` : 'Kontak WhatsApp belum dipublikasikan.';
      const whatsapp = dialog.querySelector('[data-preview-whatsapp]');
      whatsapp.href = content.contact.active && content.contact.whatsapp ? buildWhatsAppUrl(content.contact.whatsapp, content.contact.message || '') : '#';
      whatsapp.hidden = !content.contact.active || !content.contact.whatsapp;
      dialog.showModal();
      status.textContent = 'Preview visual draft terbuka khusus di dashboard administrator.';
    } catch (error) { status.textContent = error.message; }
  });
  $('#website-content-preview-dialog [data-preview-close]').addEventListener('click', () => $('#website-content-preview-dialog').close());
  $('#website-content-preview-dialog').addEventListener('click', (event) => { if (event.target === event.currentTarget) event.currentTarget.close(); });
  $('#website-content-publish').addEventListener('click', async () => {
    const status = $('#website-content-status');
    try {
      const content = readWebsiteDraft();
      if (!window.confirm('Publikasikan konten website ini sekarang?')) return;
      status.textContent = 'Menyimpan dan memublikasikan…';
      await api('/api/admin/website-content', { method: 'PUT', body: JSON.stringify({ content }) });
      await api('/api/admin/website-content/publish', { method: 'POST', body: JSON.stringify({}) });
      status.textContent = 'Konten website berhasil dipublikasikan.';
    } catch (error) { status.textContent = error.message; }
  });

  $('#whatsapp-caption-close').addEventListener('click', () => $('#whatsapp-caption-dialog').close());
  $('#whatsapp-caption-copy').addEventListener('click', async () => {
    if (!selectedCaption?.caption) return;
    try { await copyText(selectedCaption.caption); }
    catch { $('#whatsapp-caption-warning').textContent = 'Browser tidak mengizinkan clipboard. Status undangan tidak diubah; pilih dan salin teks secara manual.'; return; }
    try {
      await markDistributionActivity({ id: selectedCaption.id, guest_name: selectedCaption.guest_name }, 'copy_caption', $('#whatsapp-caption-warning'), false);
      $('#whatsapp-caption-warning').textContent = 'Caption berhasil disalin. Undangan otomatis ditandai Terkirim.';
    } catch (error) { $('#whatsapp-caption-warning').textContent = `Caption berhasil disalin, tetapi status Terkirim gagal disimpan: ${error.message}`; }
  });
  $('#whatsapp-caption-share').addEventListener('click', async () => {
    if (!selectedCaption?.share_url) return;
    if (whatsappWindow?.closed) whatsappWindow = null;
    if (!whatsappWindow) whatsappWindow = window.open('about:blank', 'infinity8-whatsapp');
    if (!whatsappWindow) { $('#whatsapp-caption-warning').textContent = 'Browser memblokir WhatsApp. Izinkan pop-up lalu coba lagi.'; return; }
    try {
      whatsappWindow.opener = null; whatsappWindow.location.replace(createWhatsAppShareUrl(selectedCaption.phone_number, selectedCaption.caption));
      const marked = await markDistributionActivity({ id: selectedCaption.id, guest_name: selectedCaption.guest_name }, 'whatsapp_open', $('#whatsapp-caption-warning'));
      if (marked) $('#whatsapp-caption-warning').textContent = `Chat WhatsApp dibuka untuk ${selectedCaption.guest_name}. Tidak ada pesan yang dikirim otomatis.`;
    } catch (error) { $('#whatsapp-caption-warning').textContent = `Chat terbuka, tetapi status belum tersimpan: ${error.message}`; }
  });
  $('#whatsapp-caption-fallback')?.addEventListener('click', async () => {
    if (!selectedCaption?.caption) return;
    try { await copyText(selectedCaption.caption); }
    catch { $('#whatsapp-caption-warning').textContent = 'Browser tidak mengizinkan clipboard. Status undangan tidak diubah; salin teks secara manual.'; return; }
    try {
      try { await markDistributionActivity({ id: selectedCaption.id, guest_name: selectedCaption.guest_name }, 'copy_caption', $('#whatsapp-caption-warning'), false); }
      catch (error) { $('#whatsapp-caption-warning').textContent = `Caption berhasil disalin, tetapi status Terkirim gagal disimpan: ${error.message}`; return; }
      if (whatsappWindow?.closed) whatsappWindow = null;
      if (!whatsappWindow) whatsappWindow = window.open('about:blank', 'infinity8-whatsapp');
      if (!whatsappWindow) throw new Error('Browser memblokir WhatsApp. Izinkan pop-up lalu coba lagi.');
      whatsappWindow.opener = null; whatsappWindow.location.replace(buildWhatsAppUrl(selectedCaption.phone_number));
      $('#whatsapp-caption-warning').textContent = `Caption berhasil disalin dan undangan ditandai Terkirim. Chat WhatsApp dibuka untuk ${selectedCaption.guest_name}; tempelkan caption secara manual.`;
    } catch (error) { $('#whatsapp-caption-warning').textContent = `Caption berhasil disalin dan undangan ditandai Terkirim, tetapi WhatsApp gagal dibuka: ${error.message}`; }
  });
  document.querySelectorAll('[data-whatsapp-export]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const summary = await loadCaption();
      const ready = summary.invitations.filter((item) => item.url_status === 'active').length;
      if (!window.confirm(`Ekspor ${summary.total} penerima: ${ready} caption siap dibagikan. URL expired/tidak aktif akan diberi peringatan. Lanjutkan?`)) return;
      const response = await fetch(adminPath(`/api/admin/whatsapp-captions?format=${button.dataset.whatsappExport}`), { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('Ekspor caption gagal.');
      const blob = await response.blob(); const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a'); anchor.href = objectUrl; anchor.download = `infinity8-whatsapp-captions.${button.dataset.whatsappExport}`;
      anchor.click(); setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) { window.alert(error.message); }
    finally { button.disabled = false; }
  }));
  $('#copy-all-invitation-urls').addEventListener('click', async (event) => {
    const button = event.currentTarget; button.disabled = true;
    try {
      const result = await loadCaption();
      const urls = result.invitations.filter((item) => item.url_status === 'active').map((item) => item.invitation_url);
      if (!urls.length) throw new Error('Belum ada URL aktif untuk disalin.');
      await copyText(urls.join('\n'));
      button.textContent = `${urls.length} URL aktif disalin`;
    } catch (error) { window.alert(error.message); }
    finally { button.disabled = false; }
  });
  document.querySelectorAll('[data-caption-export]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const params = new URLSearchParams();
      if (button.dataset.captionScope === 'selected') {
        const ids = [...$('#short-links-list').querySelectorAll('[data-short-link-guest-id]:checked')].map((input) => input.dataset.shortLinkGuestId);
        if (!ids.length) throw new Error('Pilih setidaknya satu URL di daftar yang sedang tampil.');
        ids.forEach((id) => params.append('guestIds', id));
      } else if ($('#short-link-search').value.trim()) params.set('search', $('#short-link-search').value.trim());
      const summary = await loadCaption(params);
      const ready = summary.invitations.filter((item) => item.url_status === 'active').length;
      if (!window.confirm(`Ekspor ${summary.total} penerima (${ready} caption siap dibagikan). URL expired/tidak aktif akan diberi peringatan. Lanjutkan?`)) return;
      params.set('format', button.dataset.captionExport);
      const response = await fetch(adminPath(`/api/admin/whatsapp-captions?${params}`), { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('Ekspor caption gagal.');
      const objectUrl = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a'); anchor.href = objectUrl; anchor.download = `infinity8-whatsapp-captions.${button.dataset.captionExport}`;
      anchor.click(); setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) { window.alert(error.message); }
    finally { if (button.dataset.captionScope === 'selected') updateShortLinkSelection(); else button.disabled = false; }
  }));

  async function loadAudit() {
    const box = $('#dashboard-audit-list'); box.textContent = 'Memuat audit log…';
    try {
      const { logs } = await api(`/api/admin/audit-logs?page=${auditPage}`);
      const rows = logs.map((item) => {
        const tr = document.createElement('tr');
        tr.append(cell(date(item.created_at)), cell(item.admin_identifier), cell(item.action), cell(item.target_type), cell(item.previous_state?.status || ''), cell(item.new_state?.status || ''));
        return tr;
      });
      box.replaceChildren(makeTable(['Waktu', 'Admin', 'Tindakan', 'Target', 'Sebelum', 'Sesudah'], rows));
      $('#audit-next').disabled = logs.length < 50;
    } catch (error) { box.textContent = error.message; }
  }

  $('#distribution-refresh').addEventListener('click', () => { distributionPage = 1; void loadDistribution(); });
  $('#distribution-pic-filter').addEventListener('change', () => { distributionPage = 1; void loadDistribution(); });
  $('#distribution-status-filter').addEventListener('change', () => { distributionPage = 1; void loadDistribution(); });
  function bindSearch(inputId, buttonId, resetPage, load, requestKey) {
    const input = $(`#${inputId}`); const button = buttonId ? $(`#${buttonId}`) : null; let timer = 0;
    const run = () => { window.clearTimeout(timer); resetPage(); void load(); };
    input.addEventListener('input', () => { resetPage(); beginRequest(requestKey); window.clearTimeout(timer); timer = window.setTimeout(() => { timer = 0; void load(); }, 300); });
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); run(); } });
    if (button) button.addEventListener('click', run);
  }
  bindSearch('distribution-search', null, () => { distributionPage = 1; }, loadDistribution, 'distribution');
  bindSearch('registered-search', null, () => { guestPage = 1; }, loadGuests, 'guests');
  bindSearch('rsvp-search', null, () => { rsvpPage = 1; }, loadRsvp, 'rsvp');
  bindSearch('message-search', null, () => { messagePage = 1; }, loadMessages, 'messages');
  $('#distribution-next-page').addEventListener('click', () => { distributionPage += 1; void loadDistribution(); });
  $('#distribution-pic-create-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const name = $('#distribution-pic-create-name').value.trim(); if (!name) return;
    try {
      const result = await api('/api/admin/distribution/pics', { method: 'POST', body: JSON.stringify({ name }) });
      $('#distribution-pic-master-status').textContent = result.created ? `PIC ${result.pic.pic_name} ditambahkan.` : `PIC ${result.pic.pic_name} sudah terdaftar.`;
      form.reset(); await loadDistribution();
    } catch (error) { $('#distribution-pic-master-status').textContent = error.message; }
  });
  $('#distribution-next-send').addEventListener('click', async () => {
    try {
      if (whatsappWindow?.closed) whatsappWindow = null;
      if (!whatsappWindow) whatsappWindow = window.open('about:blank', 'infinity8-whatsapp');
      if (!whatsappWindow) { $('#distribution-status').textContent = 'Browser memblokir tab WhatsApp. Izinkan pop-up lalu coba lagi.'; return; }
      const params = new URLSearchParams({ pic: $('#distribution-pic-filter').value, status: 'not_sent', search: $('#distribution-search').value.trim(), limit: '1' });
      const { invitations } = await api(`/api/admin/distribution?${params}`); const next = invitations[0];
      if (!next) { whatsappWindow.document.body.textContent = 'Tidak ada undangan yang menunggu pada filter ini.'; $('#distribution-status').textContent = 'Tidak ada undangan belum dikirim untuk filter ini.'; return; }
      await shareDistribution(next);
    } catch (error) { $('#distribution-status').textContent = error.message; }
  });
  document.querySelectorAll('[data-distribution-export]').forEach((button) => button.addEventListener('click', async () => {
    const params = new URLSearchParams({ format: button.dataset.distributionExport, pic: $('#distribution-pic-filter').value, status: $('#distribution-status-filter').value, search: $('#distribution-search').value.trim() });
    try {
      const response = await fetch(adminPath(`/api/admin/distribution/export?${params}`), { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || 'Ekspor gagal.');
      const objectUrl = URL.createObjectURL(await response.blob()); const anchor = document.createElement('a'); anchor.href = objectUrl; anchor.download = `laporan-distribusi-undangan.${button.dataset.distributionExport}`; anchor.click(); setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) { $('#distribution-status').textContent = error.message; }
  }));

  function show(view) {
    nav.querySelectorAll('button').forEach((button) => button.setAttribute('aria-current', button.dataset.adminView === view ? 'page' : 'false'));
    invitationElements.hidden = view !== 'invitations';
    document.querySelectorAll('.dashboard-view').forEach((element) => { element.hidden = element.id !== `dashboard-${view}`; });
    guestRegistry.hidden = view !== 'guests';
    const labels = { overview: ['Dashboard', 'Ringkasan acara dan aktivitas administrator.'], invitations: ['Undangan & URL', 'Buat, kelola, dan bagikan undangan personal.'], guests: ['Daftar Tamu', 'Registry tamu dan status undangan tersimpan.'], distribution: ['Distribusi Undangan', 'Atur PIC internal dan pantau pengiriman undangan.'], rsvp: ['RSVP Management', 'Pantau konfirmasi dan kehadiran tamu.'], messages: ['Ucapan & Doa', 'Tinjau dan moderasi pesan tamu.'], exports: ['Export Data', 'Unduh data administrator yang diperlukan.'], settings: ['Pengaturan Sistem', 'Kelola moderasi dan preferensi guestbook.'], 'website-content': ['Pengaturan Website', 'Atur draft konten acara sebelum dipublikasikan.'], audit: ['Audit Log', 'Riwayat tindakan administrator.'], password: ['Ganti Password', 'Perbarui password administrator dengan aman.'] };
    const [title, description] = labels[view] || labels.overview;
    $('.dashboard-pagebar h2').textContent = title;
    $('.dashboard-pagebar .breadcrumb').textContent = `Workspace / ${title}`;
    $('.dashboard-pagebar > div:nth-child(2) > p').textContent = description;
    $('.topbar-current').textContent = title;
    if (!managerAuthenticated) return;
    if (view === 'overview') void loadOverview();
    if (view === 'invitations') { void loadGuests(); void loadShortLinks(); }
    if (view === 'guests') void loadGuests();
    if (view === 'distribution') { distributionPage = 1; void loadDistribution(); }
    if (view === 'rsvp') void loadRsvp();
    if (view === 'messages') void loadMessages();
    if (view === 'settings') void loadSettings();
    if (view === 'website-content') void loadWebsiteContent();
    if (view === 'audit') void loadAudit();
  }
  window.addEventListener('dashboard-open-guests', () => show('guests'));
  window.addEventListener('dashboard-open-smart-import', () => {
    show('distribution');
    document.querySelector('#smart-import-file')?.focus();
  });
  window.addEventListener('manager-distribution-refresh', () => { void loadOverview(); if (!$('#dashboard-distribution').hidden) void loadDistribution(); });
  nav.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-admin-view]');
    if (button) {
      show(button.dataset.adminView);
      nav.classList.remove('is-open');
      $('#dashboard-menu-toggle').setAttribute('aria-expanded', 'false');
      $('#drawer-scrim').hidden = true;
    }
  });
  $('#dashboard-menu-toggle').addEventListener('click', () => {
    const open = nav.classList.toggle('is-open');
    $('#dashboard-menu-toggle').setAttribute('aria-expanded', String(open));
    $('#drawer-scrim').hidden = !open;
  });
  $('#drawer-scrim').addEventListener('click', () => {
    nav.classList.remove('is-open');
    $('#dashboard-menu-toggle').setAttribute('aria-expanded', 'false');
    $('#drawer-scrim').hidden = true;
  });
  $('.dashboard-pagebar').addEventListener('click', (event) => {
    const button = event.target.closest('[data-admin-view]');
    if (button) show(button.dataset.adminView);
  });
  $('#rsvp-refresh').addEventListener('click', () => { rsvpPage = 1; void loadRsvp(); });
  $('#registered-refresh').addEventListener('click', () => { guestPage = 1; void loadGuests(); });
  $('#registered-guests-list').addEventListener('change', updateGuestSelection);
  $('#registered-delete-selected').addEventListener('click', async () => {
    const ids = [...$('#registered-guests-list').querySelectorAll('[data-guest-uuid]:checked')].map((input) => input.dataset.guestUuid);
    await voidGuestRows(ids, `${ids.length} tamu terpilih`);
  });
  $('#registered-next').addEventListener('click', () => { guestPage += 1; void loadGuests(); });
  $('#short-links-refresh').addEventListener('click', () => { shortLinkPage = 1; void loadShortLinks(); });
  $('#short-links-next').addEventListener('click', () => { shortLinkPage += 1; void loadShortLinks(); });
  bindSearch('short-link-search', null, () => { shortLinkPage = 1; }, loadShortLinks, 'short-links');
  $('#short-links-list').addEventListener('change', updateShortLinkSelection);
  $('#short-links-delete-selected').addEventListener('click', async () => {
    const ids = [...$('#short-links-list').querySelectorAll('[data-short-link-code]:checked')].map((input) => input.dataset.shortLinkUuid);
    await voidGuestRows(ids, `${ids.length} undangan terpilih`);
  });
  $('#short-link-edit-cancel').addEventListener('click', () => $('#short-link-edit-dialog').close());
  $('#short-link-edit-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const dialog = $('#short-link-edit-dialog'); const form = event.currentTarget;
    const button = $('#short-link-edit-save'); button.disabled = true;
    try {
      if (dialog.dataset.mode === 'distribution') {
        const phoneNumber = form.elements.namedItem('phoneNumber').value.trim(); const picId = form.elements.namedItem('picId').value;
        await api('/api/admin/distribution/update', { method: 'PATCH', body: JSON.stringify({ id: dialog.dataset.guestUuid, phoneNumber, picId }) });
        $('#distribution-status').textContent = 'Nomor dan PIC diperbarui; URL personal tetap sama.';
        dialog.close(); await loadDistribution();
      } else if (dialog.dataset.mode === 'rename') {
        const guestName = form.elements.namedItem('guestName').value.trim();
        if (!guestName) throw new Error('Nama penerima wajib diisi.');
        await api('/api/generate', { method: 'POST', body: JSON.stringify({ guests: [{ guestId: dialog.dataset.guestId, guestName, phoneNumber: dialog.dataset.phone || '', previousCode: dialog.dataset.code }] }) });
        $('#short-link-edit-status').textContent = 'Nama dan slug diperbarui; URL lama tetap menjadi alias.';
        await Promise.all([loadShortLinks(), loadGuests(), loadOverview()]);
      } else {
        const dateInput = form.elements.namedItem('date'); const timeInput = form.elements.namedItem('time');
        const result = await api('/api/admin/short-links/expiry', { method: 'POST', body: JSON.stringify({ codes: [dialog.dataset.code], date: dateInput.value, time: timeInput.value, mode: 'replace' }) });
        $('#short-link-edit-status').textContent = `Masa berlaku disimpan sampai ${date(result.expiresAt)}.`;
        await Promise.all([loadShortLinks(), loadInvitationExpirySummary()]);
      }
      dialog.close();
    } catch (error) { $('#short-link-edit-status').textContent = error.message; }
    finally { button.disabled = false; }
  });
  $('#short-links-extend-selected').addEventListener('click', async () => {
    const button = $('#short-links-extend-selected');
    const codes = [...$('#short-links-list').querySelectorAll('[data-short-link-code]:checked')].map((input) => input.dataset.shortLinkCode);
    if (!codes.length) return;
    button.disabled = true;
    try {
      const result = await api('/api/admin/short-links/expiry', { method: 'POST', body: JSON.stringify({ codes, date: $('#short-links-bulk-date').value, time: $('#short-links-bulk-time').value, mode: 'extend' }) });
      $('#short-links-status').textContent = `${number(result.updatedUrlCount)} URL terpilih diperpanjang hingga ${date(result.expiresAt)}.`;
      await Promise.all([loadShortLinks(), loadInvitationExpirySummary()]);
    } catch (error) { $('#short-links-status').textContent = error.message; }
    finally { updateShortLinkSelection(); }
  });
  let smartImportPayload = null;
  let smartImportCurrentPreview = null;
  $('#smart-import-file').addEventListener('change', async (event) => {
    smartImportPayload = null;
    $('#smart-import-confirm').disabled = true;
    const box = $('#smart-import-preview'); box.replaceChildren();
    const file = event.target.files[0]; if (!file) return;
    if (file.size > 1_000_000) { $('#smart-import-status').textContent = 'File maksimal 1 MB.'; return; }
    try {
      const extension = file.name.match(/\.[^.]+$/u)?.[0]?.toLowerCase() || '.csv';
      let csvText;
      if (extension === '.csv') csvText = await file.text();
      else {
        const bytes = new Uint8Array(await file.arrayBuffer()); let binary = '';
        for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        const result = await api('/api/admin/guests/import-preview', { method: 'POST', body: JSON.stringify({ excelBase64: btoa(binary), fileExtension: extension, smartDistribution: true }) });
        csvText = result.csvText;
      }
      const preview = await api('/api/admin/guests/import-preview-smart', { method: 'POST', body: JSON.stringify({ csv: csvText }) });
      smartImportCurrentPreview = preview;
      smartImportPayload = { csv: csvText };
      const summary = document.createElement('p'); summary.textContent = `Total baris ${preview.totalRows}; baru ${preview.counts.NEW}; diperbarui ${preview.counts.UPDATE}; identik ${preview.counts.UNCHANGED}; konflik ${preview.counts.CONFLICT}; invalid ${preview.counts.INVALID}; tambahan kuota ${preview.additionalQuota}; sisa ${preview.remainingQuota}.`; box.append(summary);
      const rowElements = []; const conflictElements = [];
      for (const row of preview.rows) {
        const line = document.createElement('div'); line.className = 'preview-row';
        const description = document.createElement('span'); line.append(description);
        let fieldControls = [];
        let selectedGuest = null;
        const renderDescription = () => {
          const picAction = fieldControls.find((select) => select.dataset.field === 'pic')?.value || 'keep';
          const phoneAction = fieldControls.find((select) => select.dataset.field === 'phoneNumber')?.value || 'keep';
          const oldPic = selectedGuest?.pic || row.picExisting || row.changes?.pic?.old || '';
          const oldPhone = selectedGuest?.phoneNumber || row.phoneExisting || row.changes?.phoneNumber?.old || '';
          const nextPic = picAction === 'keep' ? oldPic : picAction === 'clear' ? '' : row.pic;
          const nextPhone = phoneAction === 'keep' ? oldPhone : phoneAction === 'clear' ? '' : row.phoneNumber;
          const picChanged = (fieldControls.length > 0 || selectedGuest) && nextPic !== oldPic;
          const phoneChanged = (fieldControls.length > 0 || selectedGuest) && nextPhone !== oldPhone;
          description.textContent = `${row.action}: ${row.name}${row.guestId ? ` (${row.guestId})` : ''}${picChanged ? ` · PIC ${oldPic || '—'} → ${nextPic || '—'}` : ''}${phoneChanged ? ` · No ${oldPhone || '—'} → ${nextPhone || '—'}` : ''}${phoneChanged ? ' · nomor berubah, perlu kirim ulang' : ''}${row.reason ? ` · ${row.reason}` : ''}`;
        };
        renderDescription();
        rowElements.push(line);
        if (row.action === 'UPDATE' || row.action === 'UNCHANGED' || (row.action === 'CONFLICT' && row.matches?.length)) {
          const controls = document.createElement('div'); controls.className = 'smart-import-field-actions';
          for (const field of ['pic', 'phoneNumber']) {
            const label = document.createElement('label');
            label.textContent = field === 'pic' ? 'PIC' : 'Nomor telepon';
            const select = document.createElement('select'); select.dataset.fieldActionRow = String(row.rowNumber); select.dataset.field = field;
            select.add(new Option('Pertahankan data existing', 'keep'));
            select.add(new Option('Gunakan data Excel', 'use'));
            select.add(new Option('Kosongkan field', 'clear'));
            select.value = (field === 'pic' ? row.pic : row.phoneNumber) ? 'use' : 'keep';
            select.addEventListener('change', renderDescription);
            fieldControls.push(select); label.append(select); controls.append(label);
          }
          line.append(controls);
          renderDescription();
        }
        if (row.action === 'CONFLICT' && row.matches?.length) {
          const select = document.createElement('select'); select.dataset.conflictRow = String(row.rowNumber); select.add(new Option('Pilih resolusi…', '')); select.add(new Option('Keluarkan baris', 'exclude'));
          for (const match of row.matches || []) select.add(new Option(`Gunakan ${match.guestId} · ${match.name}`, match.id));
          select.addEventListener('change', () => { selectedGuest = row.matches?.find((match) => match.id === select.value) || null; renderDescription(); });
          conflictElements.push(select);
        }
        if (row.action === 'INVALID' || (row.action === 'CONFLICT' && !row.matches?.length)) {
          const label = document.createElement('label');
          const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.dataset.excludeImportRow = String(row.rowNumber);
          label.append(checkbox, document.createTextNode(' Keluarkan baris ini dari impor'));
          line.append(label);
        }
      }
      const category = document.createElement('select'); category.id = 'smart-import-category-filter'; category.setAttribute('aria-label', 'Filter kategori impor');
      const displayRows = preview.rows;
      for (const action of ['ALL', 'NEW', 'UPDATE', 'UNCHANGED', 'CONFLICT', 'INVALID']) category.add(new Option(action === 'ALL' ? 'Semua kategori' : action, action));
      const search = document.createElement('input'); search.id = 'smart-import-search'; search.type = 'search'; search.placeholder = 'Cari nama atau Guest ID'; search.setAttribute('aria-label', 'Cari impor');
      const searchButton = document.createElement('button'); searchButton.type = 'button'; searchButton.className = 'button button-secondary'; searchButton.textContent = 'Cari';
      const rowsBox = document.createElement('div'); rowsBox.id = 'smart-import-filtered-rows';
      rowsBox.append(...rowElements.filter((element, index) => displayRows[index]));
      box.replaceChildren(summary, category, search, searchButton, rowsBox, ...conflictElements);
      const applyFilter = () => {
        const action = category.value; const term = search.value.trim().normalize('NFC').toLocaleLowerCase();
        for (const [index, element] of [...rowsBox.children].entries()) {
          const row = displayRows[index];
          element.hidden = (action !== 'ALL' && row.action !== action) || (term && !`${row.name} ${row.guestId || ''}`.normalize('NFC').toLocaleLowerCase().includes(term));
        }
        for (const select of conflictElements) {
          const row = preview.rows[Number(select.dataset.rowIndex)];
          select.hidden = (action !== 'ALL' && action !== 'CONFLICT') || (term && !`${row.name} ${row.guestId || ''}`.normalize('NFC').toLocaleLowerCase().includes(term));
        }
      };
      let filterTimer = 0;
      category.addEventListener('change', applyFilter);
      search.addEventListener('input', () => { window.clearTimeout(filterTimer); filterTimer = window.setTimeout(applyFilter, 300); });
      search.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); window.clearTimeout(filterTimer); applyFilter(); } });
      searchButton.addEventListener('click', () => { window.clearTimeout(filterTimer); applyFilter(); });
      for (const select of conflictElements) select.dataset.rowIndex = String(preview.rows.findIndex((row) => row.rowNumber === Number(select.dataset.conflictRow)));
      $('#smart-import-status').textContent = preview.warnings.length ? `${preview.warnings.length} perubahan nomor mengembalikan status distribusi menjadi Belum Dikirim.` : 'Periksa preview sebelum konfirmasi.';
      $('#smart-import-confirm').disabled = false;
    } catch (error) { $('#smart-import-status').textContent = error.message; }
  });
  $('#smart-import-confirm').addEventListener('click', async () => {
    if (!smartImportPayload) return;
    const button = $('#smart-import-confirm'); button.disabled = true;
    try {
      const conflicts = [...$('#smart-import-preview').querySelectorAll('[data-conflict-row]')].map((select) => ({ rowNumber: Number(select.dataset.conflictRow), choice: select.value }));
      const excludedRows = [...$('#smart-import-preview').querySelectorAll('[data-exclude-import-row]:checked')].map((checkbox) => Number(checkbox.dataset.excludeImportRow));
      const mustExclude = smartImportCurrentPreview.rows.filter((row) => row.action === 'INVALID' || (row.action === 'CONFLICT' && !row.matches?.length));
      if (mustExclude.some((row) => !excludedRows.includes(row.rowNumber))) throw new Error('Perbaiki data invalid atau centang Keluarkan baris ini dari impor.');
      const fieldActions = [...$('#smart-import-preview').querySelectorAll('[data-field-action-row]')].map((select) => ({ rowNumber: Number(select.dataset.fieldActionRow), field: select.dataset.field, action: select.value }));
      if (conflicts.some((item) => !item.choice)) throw new Error('Pilih undangan existing atau keluarkan setiap konflik.');
      if (mustExclude.length
        && !window.confirm('Baris invalid atau konflik duplikat yang dipilih akan dikeluarkan dari impor. Lanjutkan?')) throw new Error('Impor dibatalkan.');
      const resolvedExpected = smartImportCurrentPreview.rows.map((row) => {
        const choice = conflicts.find((item) => item.rowNumber === row.rowNumber);
        let guestUuid = row.guestUuid || null;
        let changes = row.changes || null;
        let existingPic = row.picExisting || '';
        let existingPhone = row.phoneExisting || '';
        let action = excludedRows.includes(row.rowNumber) ? 'EXCLUDED' : row.action;
        if (choice && row.action === 'CONFLICT' && choice.choice === 'exclude') return ['EXCLUDED', null, null];
        if (choice && row.action === 'CONFLICT') {
          const match = row.matches?.find((item) => item.id === choice.choice);
          guestUuid = match?.id || null; action = 'UPDATE';
          existingPic = match?.pic || ''; existingPhone = match?.phoneNumber || '';
          changes = { pic: row.pic && row.pic !== match?.pic ? { old: match.pic, new: row.pic } : null,
            phoneNumber: row.phoneNumber && row.phoneNumber !== match?.phoneNumber ? { old: match.phoneNumber || '', new: row.phoneNumber } : null };
        }
        if (action === 'UPDATE' || action === 'UNCHANGED') {
          const selected = Object.fromEntries(fieldActions.filter((item) => item.rowNumber === row.rowNumber).map((item) => [item.field, item.action]));
          const next = { pic: null, phoneNumber: null };
          for (const field of ['pic', 'phoneNumber']) {
            const selection = selected[field] || 'keep';
            const old = field === 'pic' ? existingPic : existingPhone;
            const value = selection === 'keep' ? old : selection === 'clear' ? '' : field === 'pic' ? row.pic : row.phoneNumber;
            next[field] = value !== old ? { old, new: value, action: selection } : null;
          }
          changes = next; action = next.pic || next.phoneNumber ? 'UPDATE' : 'UNCHANGED';
        }
        return [action, guestUuid, changes];
      });
      const expected = smartImportCurrentPreview.rows.map((row) => [row.action, row.guestUuid || null, row.changes || null, row.picExisting ?? null, row.phoneExisting ?? null, row.matches?.map((match) => [match.id, match.guestId, match.phoneNumber || '', match.pic || '']) || []]);
      const result = await api('/api/admin/guests/import', { method: 'POST', body: JSON.stringify({ ...smartImportPayload, smart: true, resolutions: conflicts, fieldActions, excludedRows, expected, resolvedExpected }) });
      $('#smart-import-status').textContent = `Selesai: ${result.created.length} baru; ${result.updated.length} diperbarui; ${result.unchanged.length} dilewati; PIC baru ${result.newPics.join(', ') || '0'}; perlu dikirim ulang ${result.resend.join(', ') || '0'}.`;
      const exportLink = document.createElement('button'); exportLink.type = 'button'; exportLink.className = 'button button-secondary'; exportLink.textContent = 'Ekspor laporan CSV';
      exportLink.addEventListener('click', async () => {
        try {
          const response = await fetch(adminPath('/api/admin/distribution/import-report'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken }, body: JSON.stringify(result) });
          if (!response.ok) throw new Error('Ekspor laporan gagal.');
          const url = URL.createObjectURL(await response.blob()); const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'laporan-impor.csv'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (error) { $('#smart-import-status').textContent = error.message; }
      });
      $('#smart-import-status').append(document.createTextNode(' '), exportLink);
      smartImportPayload = null; $('#smart-import-file').value = '';
      $('#smart-import-confirm').disabled = true;
      $('#smart-import-preview').replaceChildren();
      button.disabled = true;
      await Promise.all([loadGuests(), loadDistribution(), loadShortLinks()]);
    } catch (error) { $('#smart-import-status').textContent = error.message; button.disabled = false; }
  });
  $('#rsvp-filter').addEventListener('change', () => { rsvpPage = 1; void loadRsvp(); });
  $('#rsvp-pic-filter').addEventListener('change', () => { rsvpPage = 1; void loadRsvp(); });
  $('#rsvp-sort').addEventListener('change', () => { rsvpPage = 1; void loadRsvp(); });
  $('#rsvp-next').addEventListener('click', () => { rsvpPage += 1; void loadRsvp(); });
  $('#rsvp-prev').addEventListener('click', () => { if (rsvpPage > 1) { rsvpPage -= 1; void loadRsvp(); } });
  $('#message-refresh').addEventListener('click', () => { messagePage = 1; void loadMessages(); });
  $('#message-filter').addEventListener('change', () => { messagePage = 1; void loadMessages(); });
  $('#message-sort').addEventListener('change', () => { messagePage = 1; void loadMessages(); });
  $('#message-from').addEventListener('change', () => { messagePage = 1; void loadMessages(); });
  $('#message-to').addEventListener('change', () => { messagePage = 1; void loadMessages(); });
  $('#message-next').addEventListener('click', () => { messagePage += 1; void loadMessages(); });
  document.querySelectorAll('[data-bulk-status]').forEach((button) => button.addEventListener('click', async () => {
    const ids = [...document.querySelectorAll('#dashboard-message-list input[type=checkbox]:checked')].map((input) => input.value);
    if (!ids.length) { $('#bulk-status').textContent = 'Pilih setidaknya satu ucapan.'; return; }
    if (!window.confirm(`Ubah ${ids.length} ucapan menjadi ${button.dataset.bulkStatus}?`)) return;
    button.disabled = true;
    try {
      const result = await api('/api/admin/guestbook/bulk-moderation', { method: 'POST', body: JSON.stringify({ ids, status: button.dataset.bulkStatus }) });
      $('#bulk-status').textContent = `${result.updated} ucapan diperbarui.`;
      await loadMessages();
    } catch (error) { $('#bulk-status').textContent = error.message; }
    finally { button.disabled = false; }
  }));
  $('#audit-next').addEventListener('click', () => { auditPage += 1; void loadAudit(); });
  $('#admin-password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const status = $('#admin-password-status');
    const currentPassword = $('#admin-current-password');
    const newPassword = $('#admin-new-password');
    const confirmPassword = $('#admin-confirm-password');
    if (newPassword.value !== confirmPassword.value) {
      status.textContent = 'Password baru dan konfirmasi harus sama.';
      confirmPassword.focus();
      return;
    }
    button.disabled = true;
    status.textContent = 'Memperbarui password dengan aman…';
    const payload = { currentPassword: currentPassword.value, newPassword: newPassword.value, confirmPassword: confirmPassword.value };
    currentPassword.value = '';
    newPassword.value = '';
    confirmPassword.value = '';
    try {
      await api('/api/admin/change-password', { method: 'POST', body: JSON.stringify(payload) });
      payload.currentPassword = '';
      payload.newPassword = '';
      payload.confirmPassword = '';
      form.reset();
      window.dispatchEvent(new CustomEvent('manager-session-expired', { detail: { message: 'Password berhasil diperbarui. Silakan masuk kembali dengan password baru.' } }));
    } catch (error) {
      payload.currentPassword = '';
      payload.newPassword = '';
      payload.confirmPassword = '';
      status.textContent = error.message;
      button.disabled = false;
    }
  });
  $('#dashboard-settings-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type=submit]'); button.disabled = true;
    $('#settings-status').textContent = 'Menyimpan…';
    try {
      const data = Object.fromEntries(new FormData(form));
      await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify(data) });
      $('#settings-status').textContent = 'Pengaturan tersimpan.';
    } catch (error) { $('#settings-status').textContent = error.message; }
    finally { button.disabled = false; }
  });
  document.querySelectorAll('[name="invitation-expiry-scope"]').forEach((radio) => radio.addEventListener('change', updateInvitationExpiryImpact));
  $('#invitation-expiry-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type=submit]'); button.disabled = true;
    const status = $('#invitation-expiry-status'); status.textContent = 'Menyimpan masa berlaku…';
    try {
      const scope = document.querySelector('[name="invitation-expiry-scope"]:checked').value;
      const result = await api('/api/admin/invitation-expiry', { method: 'POST', body: JSON.stringify({ date: $('#invitation-expiry-date').value, time: $('#invitation-expiry-time').value, scope }) });
      status.textContent = scope === 'all'
        ? `Tersimpan. ${number(result.updatedUrlCount)} URL lama diperbarui; URL baru mengikuti tanggal ini.`
        : 'Tersimpan. URL lama tetap seperti semula; URL baru mengikuti tanggal ini.';
      await Promise.all([loadInvitationExpirySummary(), loadShortLinks()]);
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  });
  document.querySelectorAll('[data-reset-scope]').forEach((button) => button.addEventListener('click', () => { void openResetDialog(button.dataset.resetScope); }));
  document.querySelectorAll('[data-reset-export]').forEach((button) => button.addEventListener('click', () => { void exportBeforeReset(button.dataset.resetExport, button); }));
  $('#reset-export-confirm').addEventListener('change', updateResetConfirmation);
  $('#reset-admin-password').addEventListener('input', updateResetConfirmation);
  $('#reset-confirm-word').addEventListener('input', updateResetConfirmation);
  $('#reset-cancel').addEventListener('click', () => $('#reset-data-dialog').close());
  $('#reset-data-dialog').addEventListener('close', () => {
    $('#reset-admin-password').value = '';
    $('#reset-confirm-word').value = '';
    $('#reset-export-confirm').checked = false;
    $('#reset-dialog-status').textContent = '';
    updateResetConfirmation();
  });
  $('#reset-confirm-button').addEventListener('click', () => { if (!$('#reset-confirm-button').disabled) void performReset(); });
  document.querySelectorAll('[data-export]').forEach((button) => button.addEventListener('click', async () => {
    try {
      const params = new URLSearchParams({ type: button.dataset.export });
      if (button.dataset.status) params.set('status', button.dataset.status);
      const response = await fetch(adminPath(`/api/admin/export?${params}`), { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('Export gagal.');
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a'); anchor.href = objectUrl; anchor.download = `infinity8-${button.dataset.export}${button.dataset.status ? `-${button.dataset.status}` : ''}.csv`;
      anchor.click(); setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) { window.alert(error.message); }
  }));
  window.addEventListener('manager-authenticated', (event) => { csrfToken = event.detail.csrfToken; managerAuthenticated = true; show('overview'); });
  $('#dashboard-retry').addEventListener('click', () => { void loadOverview(); });
  window.addEventListener('manager-logged-out', () => { csrfToken = ''; managerAuthenticated = false; });
  window.addEventListener('manager-data-reset', () => {
    rsvpPage = 1; messagePage = 1; auditPage = 1; guestPage = 1;
  });
  // Establish a safe landing view before the asynchronous session check completes.
  // Authenticated data is loaded only after manager-authenticated arrives.
  renderAdminCheckpoints();
  updateAdminCountdownClock();
  show('overview');
})();
