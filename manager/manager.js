'use strict';

(() => {
  const Core = window.InvitationManagerCore;
  const invitations = [];
  let serverAvailable = false;
  let serverConfig = { canGenerate: false, secretConfigured: false, publicUrlConfigured: false };
  let bulkPreview = null;
  let importPreview = null;
  let importReady = false;
  let editId = null;
  let isGenerating = false;
  let toastTimer = 0;
  let csrfToken = '';

  const $ = (selector) => document.querySelector(selector);
  const singleForm = $('#single-form');
  const singleName = $('#single-name');
  const singlePreview = $('#single-preview');
  const singleError = $('#single-error');
  const rowsElement = $('#invitation-rows');
  const countElement = $('#invite-count');
  const generateButton = $('#generate-all');
  const exportButton = $('#export-csv');
  const configNotice = $('#configuration-notice');
  const generateNote = $('#generate-note');
  const editDialog = $('#edit-dialog');
  const editForm = $('#edit-form');
  const editName = $('#edit-name');
  const editWarning = $('#edit-warning');
  const editError = $('#edit-error');
  const loginPanel = $('#login-panel');
  const managerContent = $('#manager-content');
  const loginForm = $('#login-form');
  const loginError = $('#login-error');

  async function showAuthenticatedManager(token) {
    csrfToken = token;
    loginPanel.hidden = true;
    managerContent.hidden = false;
    $('#logout-button').hidden = false;
    await loadConfig();
  }

  function showLogin(message = '') {
    csrfToken = '';
    managerContent.hidden = true;
    loginPanel.hidden = false;
    $('#logout-button').hidden = true;
    loginError.textContent = message;
  }

  async function initializeAuthentication() {
    try {
      const response = await fetch('/api/auth/session', { cache: 'no-store', credentials: 'same-origin' });
      if (response.status === 401) {
        showLogin();
        return;
      }
      if (response.ok) {
        const body = await response.json();
        if (body.authenticated === true && typeof body.csrfToken === 'string') {
          await showAuthenticatedManager(body.csrfToken);
          return;
        }
        showLogin('Sesi tidak dapat diverifikasi. Silakan masuk kembali.');
        return;
      }
      if (response.status !== 404 && response.status !== 405) {
        showLogin('Panel tidak dapat dimuat. Muat ulang halaman atau hubungi administrator.');
        return;
      }
    } catch {
      showLogin('Panel tidak dapat dihubungi. Periksa koneksi lalu muat ulang halaman.');
      return;
    }
    loginPanel.hidden = true;
    managerContent.hidden = false;
    $('#logout-button').hidden = true;
    await loadConfig();
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = loginForm.querySelector('button[type="submit"]');
    button.disabled = true;
    loginError.textContent = '';
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: $('#login-username').value, password: $('#login-password').value })
      });
      const body = await response.json();
      if (!response.ok || body.authenticated !== true || typeof body.csrfToken !== 'string') {
        loginError.textContent = body.error || 'Kredensial tidak valid.';
        return;
      }
      loginForm.reset();
      await showAuthenticatedManager(body.csrfToken);
    } catch {
      loginError.textContent = 'Login tidak dapat diproses. Coba lagi nanti.';
    } finally {
      button.disabled = false;
    }
  });

  $('#logout-button').addEventListener('click', async () => {
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-CSRF-Token': csrfToken }
      });
      if (!response.ok && response.status !== 401) {
        showToast('Keluar belum berhasil. Periksa koneksi lalu coba lagi.');
        return;
      }
      loginForm.reset();
      showLogin('Anda telah keluar.');
    } catch {
      showToast('Keluar belum berhasil. Periksa koneksi lalu coba lagi.');
    }
  });

  const showToast = (message) => {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 2400);
  };

  const usedIds = () => new Set(invitations.map((item) => item.guestId));

  function renderConfig() {
    const generateable = serverConfig.canGenerate;
    configNotice.dataset.state = generateable ? 'ready' : 'waiting';
    if (!serverAvailable) {
      configNotice.textContent = 'Server lokal belum siap. Data yang sudah ditambahkan tetap hanya berada di sesi halaman.';
    } else if (!serverConfig.secretConfigured) {
      configNotice.textContent = 'Generate Token nonaktif karena secret belum tersedia. Jangan memasukkan secret baru sebelum pemulihan secret produksi diputuskan.';
    } else if (!serverConfig.publicUrlConfigured) {
      configNotice.textContent = 'Generate Token nonaktif karena URL publik HTTPS belum dikonfigurasi pada server lokal.';
    } else {
      configNotice.textContent = 'Konfigurasi tersedia. Pastikan secret ini adalah secret yang sama dengan backend undangan publik sebelum membuat token customer.';
    }
    generateNote.textContent = generateable
      ? 'Token dibuat sementara di memori browser. Ekspor hasil sebelum sesi berakhir.'
      : 'Daftar nama tetap dapat disiapkan; pembuatan token akan aktif setelah konfigurasi lokal tersedia.';
    updateActions();
  }

  async function loadConfig() {
    try {
      const response = await fetch('/api/status', { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error('Status lokal tidak tersedia.');
      const status = await response.json();
      serverAvailable = true;
      serverConfig = {
        canGenerate: status.canGenerate === true,
        secretConfigured: status.secretConfigured === true,
        publicUrlConfigured: status.publicUrlConfigured === true
      };
    } catch {
      serverAvailable = false;
      serverConfig = { canGenerate: false, secretConfigured: false, publicUrlConfigured: false };
    }
    renderConfig();
  }

  function updateActions() {
    const pendingCount = invitations.filter((item) => !item.invitationUrl).length;
    generateButton.disabled = !serverConfig.canGenerate || pendingCount === 0 || isGenerating;
    generateButton.textContent = pendingCount ? `Generate Token (${pendingCount})` : 'Generate Token';
    exportButton.disabled = invitations.length === 0 || isGenerating;
    singleForm.querySelector('button[type="submit"]').disabled = isGenerating;
    $('#preview-bulk').disabled = isGenerating;
    $('#add-bulk').disabled = isGenerating || !bulkPreview;
    $('#import-file').disabled = isGenerating;
    $('#add-import').disabled = isGenerating || !importPreview || !importReady;
    countElement.textContent = `${invitations.length} / ${Core.MAX_INVITATIONS} undangan`;
  }

  function addGuest(guestId, rawName) {
    if (invitations.length >= Core.MAX_INVITATIONS) throw new Error(`Batas ${Core.MAX_INVITATIONS} undangan sudah tercapai.`);
    const used = usedIds();
    const id = guestId || Core.nextGuestId(used);
    if (!id || used.has(id)) throw new Error('ID undangan kosong atau duplikat.');
    const normalized = Core.normalizeGuestName(rawName);
    invitations.push({ guestId: id, guestName: normalized.name, invitationUrl: '' });
    return normalized;
  }

  function renderPreviewTable(container, items, columns) {
    container.replaceChildren();
    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const label of columns) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = label;
      headRow.append(th);
    }
    thead.append(headRow);
    const tbody = document.createElement('tbody');
    for (const item of items) {
      const row = document.createElement('tr');
      const values = [
        item.guestId,
        item.originalName ?? item.guestName,
        item.guestName,
        item.changed ? 'Normalisasi trim/NFC' : 'Tidak berubah'
      ];
      for (const value of values) {
        const td = document.createElement('td');
        td.textContent = value;
        if (item.changed && value.startsWith('Normalisasi')) td.className = 'preview-changed';
        row.append(td);
      }
      tbody.append(row);
    }
    table.append(thead, tbody);
    container.append(table);
    container.hidden = false;
  }

  singleName.addEventListener('input', () => {
    singleError.textContent = '';
    if (!singleName.value) {
      singlePreview.textContent = 'Nama akan digunakan persis setelah trim dan normalisasi Unicode NFC.';
      return;
    }
    try {
      const preview = Core.normalizeGuestName(singleName.value);
      singlePreview.textContent = preview.changed ? `Nama yang akan digunakan: ${preview.name} (trim/NFC)` : `Nama yang akan digunakan: ${preview.name}`;
    } catch (error) {
      singlePreview.textContent = error.message;
    }
  });

  singleForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (isGenerating) return;
    singleError.textContent = '';
    try {
      const preview = Core.normalizeGuestName(singleName.value);
      if (preview.changed && !window.confirm(`Nama akan digunakan sebagai:\n${preview.name}\n\nLanjutkan dengan hasil normalisasi ini?`)) return;
      const id = Core.nextGuestId(usedIds());
      addGuest(id, singleName.value);
      singleName.value = '';
      singlePreview.textContent = 'Nama akan digunakan persis setelah trim dan normalisasi Unicode NFC.';
      renderInvitations();
    } catch (error) {
      singleError.textContent = error.message;
    }
  });

  $('#preview-bulk').addEventListener('click', () => {
    const previewElement = $('#bulk-preview');
    const addButton = $('#add-bulk');
    const countElement = $('#bulk-count');
    previewElement.hidden = true;
    previewElement.replaceChildren();
    addButton.disabled = true;
    bulkPreview = null;
    try {
      const rawNames = $('#bulk-names').value.split(/\r?\n/u).filter((name) => name.trim());
      if (!rawNames.length) throw new Error('Masukkan setidaknya satu nama.');
      if (invitations.length + rawNames.length > Core.MAX_INVITATIONS) throw new Error(`Jumlah total tidak boleh melebihi ${Core.MAX_INVITATIONS}.`);
      const ids = usedIds();
      bulkPreview = rawNames.map((rawName) => {
        const normalized = Core.normalizeGuestName(rawName);
        const guestId = Core.nextGuestId(ids);
        ids.add(guestId);
        return { guestId, guestName: normalized.name, originalName: rawName, changed: normalized.changed };
      });
      renderPreviewTable(previewElement, bulkPreview, ['ID otomatis', 'Nama dari input', 'Nama yang akan digunakan', 'Pemeriksaan']);
      countElement.textContent = `${bulkPreview.length} nama siap ditambahkan`;
      addButton.textContent = `Tambahkan ${bulkPreview.length} Undangan`;
      addButton.disabled = false;
    } catch (error) {
      countElement.textContent = error.message;
    }
  });

  $('#bulk-names').addEventListener('input', () => {
    bulkPreview = null;
    $('#bulk-preview').hidden = true;
    $('#bulk-preview').replaceChildren();
    $('#add-bulk').disabled = true;
    $('#bulk-count').textContent = 'Input berubah. Buat pratinjau lagi sebelum menambahkan.';
  });

  $('#add-bulk').addEventListener('click', () => {
    if (!bulkPreview) return;
    const ids = usedIds();
    if (invitations.length + bulkPreview.length > Core.MAX_INVITATIONS || bulkPreview.some((item) => ids.has(item.guestId))) {
      bulkPreview = null;
      $('#add-bulk').disabled = true;
      $('#bulk-count').textContent = 'Daftar berubah sejak pratinjau. Buat pratinjau ulang.';
      return;
    }
    if (bulkPreview.some((item) => item.changed) && !window.confirm('Nama pada pratinjau berbeda dari input karena trim atau normalisasi NFC. Lanjutkan dengan nama hasil pratinjau?')) return;
    for (const item of bulkPreview) invitations.push({ guestId: item.guestId, guestName: item.guestName, invitationUrl: '' });
    $('#bulk-names').value = '';
    $('#bulk-preview').hidden = true;
    $('#bulk-count').textContent = '';
    $('#add-bulk').disabled = true;
    bulkPreview = null;
    renderInvitations();
  });

  $('#import-file').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    const previewElement = $('#import-preview');
    const addButton = $('#add-import');
    $('#import-error').textContent = '';
    previewElement.hidden = true;
    previewElement.replaceChildren();
    addButton.disabled = true;
    importPreview = null;
    importReady = false;
    $('#import-ack-wrap')?.remove();
    if (!file) return;
    if (file.size > 1024 * 1024) {
      $('#import-error').textContent = 'File CSV maksimal 1 MB.';
      return;
    }
    try {
      let csvText;
      try {
        csvText = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      } catch {
        throw new Error('File harus menggunakan encoding UTF-8 yang valid.');
      }
      importPreview = Core.previewImport(csvText, invitations);
      renderPreviewTable(previewElement, importPreview, ['ID', 'Nama dari file', 'Nama yang akan digunakan', 'Pemeriksaan']);
      const hasChanges = importPreview.some((item) => item.changed);
      if (hasChanges) {
        const label = document.createElement('label');
        label.id = 'import-ack-wrap';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = 'import-ack';
        checkbox.className = 'normalization-check';
        checkbox.addEventListener('change', () => {
          importReady = checkbox.checked;
          addButton.disabled = isGenerating || !importReady;
        });
        label.append(checkbox, document.createTextNode(' Saya telah memeriksa perubahan nama trim/NFC pada pratinjau.'));
        previewElement.after(label);
        addButton.disabled = true;
      } else {
        importReady = true;
        addButton.disabled = isGenerating ? true : false;
      }
      addButton.textContent = `Tambahkan ${importPreview.length} Undangan`;
    } catch (error) {
      $('#import-error').textContent = error.message;
    }
  });

  $('#add-import').addEventListener('click', () => {
    if (!importPreview) return;
    const ids = usedIds();
    if (invitations.length + importPreview.length > Core.MAX_INVITATIONS || importPreview.some((item) => ids.has(item.guestId))) {
      importPreview = null;
      $('#add-import').disabled = true;
      $('#import-error').textContent = 'Daftar berubah sejak pratinjau. Pilih ulang file untuk memvalidasi kembali.';
      return;
    }
    for (const item of importPreview) invitations.push({
      guestId: item.guestId,
      guestName: item.guestName,
      invitationUrl: ''
    });
    $('#import-file').value = '';
    $('#import-preview').hidden = true;
    $('#import-preview').replaceChildren();
    $('#import-ack-wrap')?.remove();
    $('#add-import').disabled = true;
    $('#import-error').textContent = '';
    importPreview = null;
    importReady = false;
    renderInvitations();
  });

  function createRowButton(label, action, disabled = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'row-button';
    button.textContent = label;
    button.disabled = disabled;
    button.addEventListener('click', action);
    return button;
  }

  function renderInvitations() {
    const query = $('#search-name').value.trim().toLocaleLowerCase();
    rowsElement.replaceChildren();
    const visible = invitations.filter((item) => item.guestName.toLocaleLowerCase().includes(query));
    if (!visible.length) {
      const row = document.createElement('tr');
      row.className = 'empty-row';
      const cell = document.createElement('td');
      cell.colSpan = 4;
      cell.textContent = invitations.length ? 'Tidak ada nama yang cocok.' : 'Belum ada undangan ditambahkan.';
      row.append(cell);
      rowsElement.append(row);
    }

    for (const item of visible) {
      const row = document.createElement('tr');
      const idCell = document.createElement('td');
      idCell.textContent = item.guestId;
      const nameCell = document.createElement('td');
      nameCell.className = 'name-cell';
      nameCell.textContent = item.guestName;
      const statusCell = document.createElement('td');
      statusCell.className = 'status-cell';
      const status = document.createElement('span');
      status.className = 'status-label';
      status.textContent = item.invitationUrl ? 'Token dibuat · URL personal' : 'Menunggu token';
      statusCell.append(status);
      if (item.invitationUrl) {
        const link = document.createElement('a');
        link.className = 'invitation-url';
        link.href = item.invitationUrl;
        link.textContent = item.invitationUrl;
        link.title = item.invitationUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        statusCell.append(link);
      }
      const actions = document.createElement('td');
      actions.className = 'row-actions';
      if (item.invitationUrl) actions.append(createRowButton('Salin URL', () => copyUrl(item.invitationUrl), isGenerating));
      actions.append(createRowButton('Edit Nama', () => openEdit(item), isGenerating));
      if (!item.invitationUrl) actions.append(createRowButton('Hapus', () => removeGuest(item), isGenerating));
      row.append(idCell, nameCell, statusCell, actions);
      rowsElement.append(row);
    }
    updateActions();
  }

  async function copyUrl(url) {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const temporary = document.createElement('textarea');
      temporary.value = url;
      temporary.setAttribute('readonly', '');
      temporary.className = 'clipboard-fallback';
      document.body.append(temporary);
      temporary.select();
      const copied = document.execCommand('copy');
      temporary.remove();
      if (!copied) {
        showToast('Browser tidak mengizinkan penyalinan. Pilih URL secara manual.');
        return;
      }
    }
    showToast('URL berhasil disalin.');
  }

  function removeGuest(item) {
    if (item.invitationUrl) return;
    const index = invitations.indexOf(item);
    if (index >= 0) invitations.splice(index, 1);
    renderInvitations();
  }

  function openEdit(item) {
    editId = item.guestId;
    editName.value = item.guestName;
    editError.textContent = '';
    editWarning.textContent = item.invitationUrl
      ? 'Perubahan memerlukan token baru untuk baris ini. Tautan lama tidak dapat dicabut secara individual dan tetap dapat menampilkan nama lama sampai kedaluwarsa. Jika secret berubah, semua token lama tidak lagi valid.'
      : 'Nama disimpan setelah trim dan normalisasi Unicode NFC.';
    editDialog.showModal();
    editName.focus();
  }

  $('#cancel-edit').addEventListener('click', () => editDialog.close());
  editDialog.addEventListener('click', (event) => { if (event.target === editDialog) editDialog.close(); });
  editForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isGenerating) return;
    editError.textContent = '';
    const item = invitations.find((guest) => guest.guestId === editId);
    if (!item) { editDialog.close(); return; }
    let normalized;
    try {
      normalized = Core.normalizeGuestName(editName.value);
    } catch (error) {
      editError.textContent = error.message;
      return;
    }
    if (normalized.changed && !window.confirm(`Nama akan digunakan sebagai:\n${normalized.name}\n\nLanjutkan dengan hasil normalisasi ini?`)) return;
    if (normalized.name === item.guestName) { editDialog.close(); return; }

    if (item.invitationUrl) {
      if (!serverConfig.canGenerate) {
        editError.textContent = 'Konfigurasi token belum tersedia. Nama dan token lama tidak diubah.';
        return;
      }
      const approved = window.confirm('Buat token baru untuk nama ini? Tautan lama tidak dapat dicabut individual dan akan tetap berlaku sampai kedaluwarsa. Bagikan tautan baru kepada penerima.');
      if (!approved) return;
      const result = await generateGuests([{ guestId: item.guestId, guestName: normalized.name }]);
      if (!result) return;
      const replacement = result[0];
      item.guestName = replacement.guestName;
      item.invitationUrl = replacement.invitationUrl;
      editDialog.close();
      renderInvitations();
      showToast('Nama diperbarui dan URL baru dibuat.');
      return;
    }

    item.guestName = normalized.name;
    editDialog.close();
    renderInvitations();
  });

  async function generateGuests(guests) {
    if (isGenerating) return null;
    isGenerating = true;
    updateActions();
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
      const response = await fetch('/api/generate', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
        body: JSON.stringify({ guests })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Token tidak dapat dibuat.');
      if (!Array.isArray(body.invitations) || body.invitations.length !== guests.length) throw new Error('Hasil token tidak lengkap.');
      const expected = new Set(guests.map((guest) => guest.guestId));
      for (const result of body.invitations) {
        if (!expected.has(result.guestId) || typeof result.invitationUrl !== 'string' || !result.invitationUrl.startsWith('https://')) throw new Error('Hasil token tidak cocok dengan daftar.');
      }
      return body.invitations;
    } catch (error) {
      showToast(error.message);
      return null;
    } finally {
      isGenerating = false;
      updateActions();
    }
  }

  generateButton.addEventListener('click', async () => {
    const pending = invitations.filter((item) => !item.invitationUrl);
    if (!pending.length || !serverConfig.canGenerate) return;
    if (!window.confirm(`Buat ${pending.length} token? Pastikan secret lokal sama dengan secret backend publik.`)) return;
    generateButton.disabled = true;
    const created = await generateGuests(pending.map(({ guestId, guestName }) => ({ guestId, guestName })));
    if (created) {
      const byId = new Map(created.map((item) => [item.guestId, item]));
      for (const item of pending) {
        const result = byId.get(item.guestId);
        if (!result) continue;
        item.guestName = result.guestName;
        item.invitationUrl = result.invitationUrl;
      }
      showToast(`${created.length} URL personal siap diekspor.`);
    }
    renderInvitations();
  });

  exportButton.addEventListener('click', () => {
    if (!invitations.length) return;
    const csv = Core.exportCsv(invitations);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'infinity-8-invitations.csv';
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('CSV diekspor ke perangkat ini. Perlakukan file sebagai data rahasia.');
  });

  $('#search-name').addEventListener('input', renderInvitations);
  renderInvitations();
  initializeAuthentication();
})();
