'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const nav = $('.dashboard-nav');
  const invitationElements = [...document.querySelectorAll('.dashboard-main > .panel:not(.dashboard-view), .dashboard-main > .session-notice, .dashboard-main > .configuration-notice, .dashboard-main > .toast')];
  let csrfToken = '';
  let rsvpPage = 1;
  let messagePage = 1;
  let auditPage = 1;
  let guestPage = 1;
  let registryCsv = '';
  const adminPath = (value) => window.InvitationManagerCore.adminPath(value);

  async function api(path, options = {}) {
    const response = await fetch(adminPath(path), { credentials: 'same-origin', cache: 'no-store', ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken } : {}), ...options.headers } });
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
    rows.forEach((row) => body.append(row));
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
    box.textContent = 'Memuat statistik…';
    try {
      const stats = await api('/api/admin/dashboard');
      const fields = [['Undangan terdaftar', stats.invitations], ['Hadir', stats.attending], ['Tidak hadir', stats.not_attending],
        ['Belum konfirmasi', stats.unconfirmed], ['Konfirmasi', `${stats.confirmationPercent}%`], ['Total ucapan', stats.messages],
        ['Published', stats.published], ['Pending', stats.pending], ['Hidden', stats.hidden], ['Rejected', stats.rejected],
        ['Deleted', stats.deleted], ['Mode publikasi', stats.publication_mode]];
      box.replaceChildren(...fields.map(([label, value]) => {
        const item = document.createElement('div');
        const text = document.createElement('span'); text.textContent = label;
        const number = document.createElement('strong'); number.textContent = String(value);
        item.append(text, number); return item;
      }));
    } catch (error) { box.textContent = error.message; }
  }

  async function loadRsvp() {
    const box = $('#dashboard-rsvp-list'); box.textContent = 'Memuat RSVP…';
    try {
      const params = new URLSearchParams({ page: String(rsvpPage), status: $('#rsvp-filter').value, search: $('#rsvp-search').value, sort: $('#rsvp-sort').value });
      const { responses } = await api(`/api/admin/rsvp?${params}`);
      const rows = responses.map((item) => {
        const tr = document.createElement('tr');
        tr.append(cell(item.guest_id || 'Langsung'), cell(item.guest_name), cell(item.attendance_status || 'Belum konfirmasi'), cell(item.guest_count ?? '—'), cell(item.invitation_source === 'personal' ? 'Personal' : 'Langsung'), cell(date(item.updated_at)), cell(item.message_count), cell(item.invitation_status || '—'));
        return tr;
      });
      box.replaceChildren(makeTable(['ID', 'Nama pengisi', 'Kehadiran', 'Jumlah tamu', 'Sumber', 'Terakhir', 'Ucapan', 'Undangan'], rows));
      $('#rsvp-next').disabled = responses.length < 25;
    } catch (error) { box.textContent = error.message; }
  }

  async function loadGuests() {
    const box = $('#registered-guests-list'); box.textContent = 'Memuat daftar tamu…';
    try {
      const params = new URLSearchParams({ page: String(guestPage), search: $('#registered-search').value });
      const { guests } = await api(`/api/admin/guests?${params}`);
      const rows = guests.map((item) => {
        const tr = document.createElement('tr');
        tr.append(cell(item.guest_id), cell(item.guest_name), cell(item.invitation_status), cell(item.attendance_status || 'Belum konfirmasi'), cell(date(item.created_at)));
        return tr;
      });
      box.replaceChildren(makeTable(['ID', 'Nama', 'Undangan', 'RSVP', 'Dibuat'], rows));
      $('#registered-next').disabled = guests.length < 25;
    } catch (error) { box.textContent = error.message; }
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
    const box = $('#dashboard-message-list'); box.textContent = 'Memuat ucapan…';
    try {
      const params = new URLSearchParams({ page: String(messagePage), status: $('#message-filter').value, search: $('#message-search').value, sort: $('#message-sort').value });
      if ($('#message-from').value) params.set('from', $('#message-from').value);
      if ($('#message-to').value) params.set('to', $('#message-to').value);
      const { messages } = await api(`/api/admin/guestbook/messages?${params}`);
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
      $('#message-next').disabled = messages.length < 25;
    } catch (error) { box.textContent = error.message; }
  }

  async function loadSettings() {
    try {
      const settings = await api('/api/admin/settings');
      const form = $('#dashboard-settings-form');
      for (const [key, value] of Object.entries(settings)) if (form.elements.namedItem(key)) form.elements.namedItem(key).value = value;
      $('#settings-status').textContent = '';
    } catch (error) { $('#settings-status').textContent = error.message; }
  }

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

  function show(view) {
    nav.querySelectorAll('button').forEach((button) => button.setAttribute('aria-current', button.dataset.adminView === view ? 'page' : 'false'));
    invitationElements.forEach((element) => { element.hidden = view !== 'invitations'; });
    document.querySelectorAll('.dashboard-view').forEach((element) => { element.hidden = element.id !== `dashboard-${view}`; });
    if (view === 'overview') void loadOverview();
    if (view === 'invitations') void loadGuests();
    if (view === 'rsvp') void loadRsvp();
    if (view === 'messages') void loadMessages();
    if (view === 'settings') void loadSettings();
    if (view === 'audit') void loadAudit();
  }
  nav.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-admin-view]');
    if (button) {
      show(button.dataset.adminView);
      nav.classList.remove('is-open');
      $('#dashboard-menu-toggle').setAttribute('aria-expanded', 'false');
    }
  });
  $('#dashboard-menu-toggle').addEventListener('click', () => {
    const open = nav.classList.toggle('is-open');
    $('#dashboard-menu-toggle').setAttribute('aria-expanded', String(open));
  });
  $('#rsvp-refresh').addEventListener('click', () => { rsvpPage = 1; void loadRsvp(); });
  $('#registered-refresh').addEventListener('click', () => { guestPage = 1; void loadGuests(); });
  $('#registered-next').addEventListener('click', () => { guestPage += 1; void loadGuests(); });
  $('#registry-import-file').addEventListener('change', async (event) => {
    registryCsv = '';
    $('#registry-import-confirm').disabled = true;
    const preview = $('#registry-import-preview'); preview.replaceChildren();
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 100_000) { $('#registry-import-status').textContent = 'CSV terlalu besar.'; return; }
    try {
      const source = await file.text();
      const rows = window.InvitationManagerCore.parseCsv(source);
      const legacy = rows[0]?.length === 3 && rows[0][0].trim() === 'guestId' && rows[0][1].trim() === 'guestName' && rows[0][2].trim() === 'invitationUrl';
      const entries = legacy ? rows.slice(1).map((row) => ({ guestId: row[0], originalName: row[1], guestName: window.InvitationManagerCore.normalizeGuestName(row[1]).name, changed: row[1] !== window.InvitationManagerCore.normalizeGuestName(row[1]).name }))
        : window.InvitationManagerCore.previewImport(source);
      if (legacy && (entries.length < 1 || entries.length > 150 || new Set(entries.map((entry) => entry.guestId)).size !== entries.length || entries.some((entry) => !entry.guestId))) throw new Error('ID duplikat atau jumlah data tidak valid.');
      for (const entry of entries) {
        const row = document.createElement('p');
        row.textContent = `${entry.guestId} — ${entry.guestName}${entry.changed ? ` (asal: ${entry.originalName})` : ''}${legacy ? ' · tautan lama disertakan' : ''}`;
        preview.append(row);
      }
      registryCsv = source;
      $('#registry-import-status').textContent = `${entries.length} data siap diperiksa. ${legacy ? 'Token lama akan dipetakan setelah validasi server.' : 'Tanpa URL, token lama belum terhubung.'}`;
      $('#registry-import-confirm').disabled = false;
    } catch (error) { $('#registry-import-status').textContent = error.message; }
  });
  $('#registry-import-confirm').addEventListener('click', async () => {
    if (!registryCsv || !window.confirm('Impor daftar yang telah diperiksa ke registry persisten?')) return;
    const button = $('#registry-import-confirm'); button.disabled = true;
    try {
      const result = await api('/api/admin/guests/import', { method: 'POST', body: JSON.stringify({ csv: registryCsv }) });
      $('#registry-import-status').textContent = `${result.imported} data diimpor. ${result.warning || ''}`;
      registryCsv = '';
      $('#registry-import-preview').replaceChildren();
      await loadGuests();
    } catch (error) { $('#registry-import-status').textContent = error.message; button.disabled = false; }
  });
  $('#rsvp-filter').addEventListener('change', () => { rsvpPage = 1; void loadRsvp(); });
  $('#rsvp-next').addEventListener('click', () => { rsvpPage += 1; void loadRsvp(); });
  $('#message-refresh').addEventListener('click', () => { messagePage = 1; void loadMessages(); });
  $('#message-filter').addEventListener('change', () => { messagePage = 1; void loadMessages(); });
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
  window.addEventListener('manager-authenticated', (event) => { csrfToken = event.detail.csrfToken; show('overview'); });
  window.addEventListener('manager-logged-out', () => { csrfToken = ''; });
  show('overview');
})();
