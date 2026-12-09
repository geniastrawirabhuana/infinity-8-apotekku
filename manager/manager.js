'use strict';

(() => {
  const Core = window.InvitationManagerCore;
  const invitations = [];
  let serverAvailable = false;
  let serverConfig = { canGenerate: false, secretConfigured: false, publicUrlConfigured: false };
  let registeredIds = new Set();
  let recoverableGuests = [];
  let registeredGuestNames = [];
  let distributionPics = [];
  let bulkPreview = null;
  let importPreview = null;
  let importInactivePics = [];
  let importReady = false;
  let editId = null;
  let isGenerating = false;
  let toastTimer = 0;
  let csrfToken = '';
  let authGeneration = 0;
  let configurationError = '';
  let whatsappWindow = null;

  const $ = (selector) => document.querySelector(selector);
  const singleForm = $('#single-form');
  const singleName = $('#single-name');
  const singlePhone = $('#single-phone');
  const singlePreview = $('#single-preview');
  const singleError = $('#single-error');
  const rowsElement = $('#invitation-rows');
  const countElement = $('#invite-count');
  const generateButton = $('#generate-all');
  const recoverButton = $('#recover-registered');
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
    const generation = ++authGeneration;
    csrfToken = token;
    $('#auth-checking').hidden = true;
    loginPanel.hidden = true;
    managerContent.hidden = false;
    $('#logout-button').hidden = false;
    await loadConfig();
    if (generation !== authGeneration || !csrfToken) return;
    window.setTimeout(() => {
      if (generation === authGeneration && csrfToken) {
        window.dispatchEvent(new CustomEvent('manager-authenticated', { detail: { csrfToken: token } }));
      }
    }, 0);
  }

  function showLogin(message = '') {
    authGeneration += 1;
    csrfToken = '';
    managerContent.hidden = true;
    $('#auth-checking').hidden = true;
    loginPanel.hidden = false;
    $('#logout-button').hidden = true;
    loginError.textContent = message;
    window.dispatchEvent(new Event('manager-logged-out'));
  }

  async function initializeAuthentication() {
    try {
      const response = await fetch(Core.adminPath('/api/auth/session'), { cache: 'no-store', credentials: 'same-origin' });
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
      showLogin('Panel tidak dapat memverifikasi sesi. Muat ulang halaman atau hubungi administrator.');
      return;
    } catch {
      showLogin('Panel tidak dapat dihubungi. Periksa koneksi lalu muat ulang halaman.');
      return;
    }
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = loginForm.querySelector('button[type="submit"]');
    button.disabled = true;
    loginError.textContent = '';
    try {
      const response = await fetch(Core.adminPath('/api/auth/login'), {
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
  // Keep the form inert until the POST-only JavaScript handler is ready.
  const loginFields = $('#login-fields');
  loginFields.disabled = false;
  loginForm.querySelector('button[type="submit"]').disabled = false;
  loginForm.dataset.authReady = 'true';

  $('#logout-button').addEventListener('click', async () => {
    try {
      const response = await fetch(Core.adminPath('/api/auth/logout'), {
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

  window.addEventListener('manager-session-expired', (event) => showLogin(event.detail?.message || 'Sesi berakhir. Silakan masuk kembali.'));
  window.setInterval(async () => {
    if (managerContent.hidden || !csrfToken) return;
    try {
      const response = await fetch(Core.adminPath('/api/auth/session'), { cache: 'no-store', credentials: 'same-origin' });
      if (response.status === 401) window.dispatchEvent(new Event('manager-session-expired'));
    } catch { /* A transient network failure must not discard an otherwise valid session. */ }
  }, 60_000);

  const showToast = (message) => {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 2400);
  };

  const usedIds = () => new Set([...registeredIds, ...invitations.map((item) => item.guestId)]);

  function renderConfig() {
    const generateable = serverConfig.canGenerate;
    configNotice.dataset.state = generateable ? 'ready' : 'waiting';
    if (!serverAvailable) {
      configNotice.textContent = configurationError || 'Konfigurasi administrator belum tersedia. Muat ulang halaman atau masuk kembali.';
    } else if (!serverConfig.secretConfigured) {
      configNotice.textContent = 'Pembuatan URL nonaktif karena konfigurasi undangan internal belum tersedia.';
    } else if (!serverConfig.publicUrlConfigured) {
      configNotice.textContent = 'Pembuatan URL nonaktif karena URL publik HTTPS belum dikonfigurasi pada server.';
    } else if (serverConfig.remaining === 0) {
      configNotice.textContent = 'Batas 150 undangan terdaftar sudah tercapai. Tautan untuk data terdaftar masih dapat dibuat ulang.';
    } else {
      configNotice.textContent = 'Konfigurasi tersedia. Pastikan secret ini adalah secret yang sama dengan backend undangan publik sebelum membuat token customer.';
    }
    generateNote.textContent = generateable
      ? `URL tersimpan di registry server setelah dibuat. Sisa kapasitas registry: ${serverConfig.remaining ?? 150}. Ekspor daftar untuk dibagikan.`
      : serverConfig.remaining === 0 ? 'Sisa kapasitas registry: 0.' : 'Daftar nama dapat disiapkan; pembuatan URL aktif setelah konfigurasi tersedia.';
    updateActions();
  }

  async function loadConfig() {
    try {
      const response = await fetch(Core.adminPath('/api/status'), { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error('Status lokal tidak tersedia.');
      const status = await response.json();
      serverAvailable = true;
      configurationError = '';
      serverConfig = {
        canGenerate: status.canGenerate === true,
        secretConfigured: status.secretConfigured === true,
        publicUrlConfigured: status.publicUrlConfigured === true,
        publicOrigin: typeof status.publicOrigin === 'string' ? status.publicOrigin : '',
        databaseConfigured: status.databaseConfigured === true,
        remaining: Number.isInteger(status.remaining) ? status.remaining : 150
      };
      registeredIds = new Set(Array.isArray(status.registeredIds) ? status.registeredIds : []);
      recoverableGuests = Array.isArray(status.recoverableGuests) ? status.recoverableGuests : [];
      if (status.databaseConfigured) {
        const namesResponse = await fetch(Core.adminPath('/api/admin/guests/names'), { cache: 'no-store', credentials: 'same-origin' });
        if (namesResponse.ok) registeredGuestNames = (await namesResponse.json()).guests || [];
      } else registeredGuestNames = [];
      try {
        const picResponse = await fetch(Core.adminPath('/api/admin/distribution/pics'), { cache: 'no-store', credentials: 'same-origin' });
        if (picResponse.ok) {
          const distribution = await picResponse.json();
          distributionPics = Array.isArray(distribution.pics) ? distribution.pics : [];
          renderPicOptions();
        }
      } catch { /* Keep the form usable if the PIC list is temporarily unavailable. */ }
      for (const item of invitations) {
        const persisted = recoverableGuests.find((guest) => guest.guestId === item.guestId && guest.guestName === item.guestName);
        if (persisted) { item.guestUuid = persisted.guestUuid; if (!item.invitationUrl) item.recovered = true; }
      }
    } catch (error) {
      serverAvailable = false;
      configurationError = error.message || 'Konfigurasi administrator gagal dimuat.';
      serverConfig = { canGenerate: false, secretConfigured: false, publicUrlConfigured: false };
      registeredIds = new Set();
      recoverableGuests = [];
      registeredGuestNames = [];
    }
    renderConfig();
  }

  function renderPicOptions() {
    for (const selector of [$('#single-pic'), $('#bulk-pic')]) {
      if (!selector) continue;
      const previous = selector.value;
      selector.replaceChildren(new Option('Belum Ditugaskan', ''), ...distributionPics.filter((pic) => pic.is_active).map((pic) => new Option(pic.pic_name, pic.id)), new Option('Tambah PIC Baru…', '__new__'));
      selector.value = [...selector.options].some((option) => option.value === previous) ? previous : '';
    }
  }

  function selectDistributionPic(selector) {
    if (selector.value === '__new__') return { cancelled: true, pic: '' };
    const pic = distributionPics.find((item) => item.id === selector.value && item.is_active);
    return { cancelled: false, pic: pic?.pic_name || '' };
  }

  async function createDistributionPic(selector, input, wrapper, status, saveButton) {
    const name = input.value.trim();
    if (!name) { status.textContent = 'Nama PIC wajib diisi.'; return; }
    status.textContent = 'Menyimpan PIC…';
    saveButton.disabled = true;
    input.disabled = true;
    selector.disabled = true;
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
      const response = await fetch(Core.adminPath('/api/admin/distribution/pics'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers, body: JSON.stringify({ name }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'PIC tidak dapat disimpan.');
      if (!distributionPics.some((item) => item.id === body.pic.id)) distributionPics.push({ ...body.pic, total: 0, sent: 0, not_sent: 0, progress: 0 });
      else Object.assign(distributionPics.find((item) => item.id === body.pic.id), body.pic);
      renderPicOptions();
      selector.value = body.pic.id;
      input.value = '';
      wrapper.hidden = true;
      status.textContent = `PIC ${body.pic.pic_name} siap dipilih.`;
    } catch (error) { status.textContent = error.message; }
    finally { saveButton.disabled = false; input.disabled = false; selector.disabled = false; }
  }

  for (const [selectId, wrapId, inputId, saveId, statusId] of [
    ['single-pic', 'single-new-pic-wrap', 'single-new-pic-name', 'single-new-pic-save', 'single-new-pic-status'],
    ['bulk-pic', 'bulk-new-pic-wrap', 'bulk-new-pic-name', 'bulk-new-pic-save', 'bulk-new-pic-status']
  ]) {
    const selector = $(`#${selectId}`); const wrapper = $(`#${wrapId}`); const input = $(`#${inputId}`); const status = $(`#${statusId}`); const saveButton = $(`#${saveId}`);
    selector.addEventListener('change', () => { wrapper.hidden = selector.value !== '__new__'; status.textContent = ''; if (!wrapper.hidden) input.focus(); });
    saveButton.addEventListener('click', () => { void createDistributionPic(selector, input, wrapper, status, saveButton); });
  }

  function updateActions() {
    const pendingCount = invitations.filter((item) => !item.invitationUrl).length;
    const newCount = invitations.filter((item) => !item.invitationUrl && !registeredIds.has(item.guestId)).length;
    generateButton.disabled = !serverConfig.canGenerate || pendingCount === 0 || newCount > (serverConfig.remaining ?? 150) || isGenerating;
    recoverButton.disabled = isGenerating || !recoverableGuests.some((guest) => !invitations.some((item) => item.guestId === guest.guestId));
    generateButton.textContent = pendingCount ? `Coba Buat URL Tertunda (${pendingCount})` : 'URL Otomatis Aktif';
    exportButton.disabled = invitations.length === 0 || isGenerating;
    singleForm.querySelector('button[type="submit"]').disabled = isGenerating;
    $('#preview-bulk').disabled = isGenerating;
    $('#add-bulk').disabled = isGenerating || !bulkPreview;
    $('#import-file').disabled = isGenerating;
    $('#add-import').disabled = isGenerating || !importPreview || !importReady;
    countElement.textContent = `${invitations.length} / ${Core.MAX_INVITATIONS} undangan`;
  }

  function addGuest(guestId, rawName, rawPhone = '', distributionPic = '') {
    if (invitations.length >= Core.MAX_INVITATIONS) throw new Error(`Batas ${Core.MAX_INVITATIONS} undangan sudah tercapai.`);
    const used = usedIds();
    const id = guestId || Core.nextGuestId(used);
    if (!id || used.has(id)) throw new Error('ID undangan kosong atau duplikat.');
    const normalized = Core.normalizeGuestName(rawName);
    invitations.push({ guestId: id, guestName: normalized.name, phoneNumber: Core.normalizeGuestPhone(rawPhone), distributionPic, invitationUrl: '' });
    return normalized;
  }

  function findNameMatches(rawName) {
    const normalized = Core.normalizeGuestName(rawName).name.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
    return registeredGuestNames.filter((guest) => guest.guestName.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase() === normalized);
  }

  function confirmNameReuse(rawName) {
    const matches = findNameMatches(rawName);
    if (!matches.length) return { proceed: true, duplicate: false };
    const options = matches.map((guest, index) => `${index + 1}. ${guest.guestId} — ${guest.guestName}`).join('\n');
    const choice = window.prompt(`Nama ini sudah terdaftar. Masukkan nomor untuk memilih undangan existing, atau ketik BARU untuk membuat penerima terpisah.\n${options}\nKosongkan untuk membatalkan.`);
    if (choice === null || choice.trim() === '') return { proceed: false };
    if (choice.trim().toLocaleUpperCase() === 'BARU' && window.confirm('Buat undangan terpisah untuk penerima bernama sama?')) return { proceed: true, duplicate: true };
    const selected = matches[Number(choice.trim()) - 1];
    if (!selected) return { proceed: false };
    window.alert(`Undangan existing dipilih: ${selected.guestId}. Gunakan menu Distribusi Undangan untuk memperbarui PIC atau nomor telepon.`);
    return { proceed: false, duplicate: true, existing: selected };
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
      const values = columns.map((column) => ({
        'ID': item.guestId,
        'ID otomatis': item.guestId,
        'Nama dari input': item.originalName ?? item.guestName,
        'Nama yang akan digunakan': item.guestName,
        'Nama Perusahaan': item.guestName,
        'PIC': item.distributionPic || 'Belum Ditugaskan',
        'No Telp': item.phoneNumber ? `+${item.phoneNumber}` : '—',
        'Pemeriksaan': item.changed ? 'Normalisasi trim/NFC' : 'Tidak berubah'
      })[column] ?? '');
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

  function renderInactivePicChoices() {
    const box = $('#import-pic-warnings');
    box.replaceChildren();
    for (const pic of importInactivePics) {
      const label = document.createElement('label');
      label.textContent = `PIC “${pic.name}” nonaktif. Pilih penanganan:`;
      const select = document.createElement('select');
      select.dataset.inactivePicId = pic.id;
      select.setAttribute('aria-label', `Penanganan PIC ${pic.name} yang nonaktif`);
      select.append(new Option('Pilih penanganan', ''), new Option('Tetap ditugaskan; biarkan nonaktif', 'keep'), new Option('Aktifkan kembali', 'reactivate'), new Option('Ubah menjadi Belum Ditugaskan', 'unassigned'));
      select.addEventListener('change', updateImportReady);
      label.append(select);
      box.append(label);
    }
  }

  function updateImportReady() {
    const nameReady = !importPreview?.some((item) => item.changed) || Boolean($('#import-ack')?.checked);
    const picReady = importInactivePics.every((pic) => Boolean(document.querySelector(`#import-pic-warnings select[data-inactive-pic-id="${pic.id}"]`)?.value));
    importReady = nameReady && picReady;
    $('#add-import').disabled = isGenerating || !importReady || !importPreview;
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

  singleForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isGenerating) return;
    singleError.textContent = '';
    try {
      const preview = Core.normalizeGuestName(singleName.value);
      const duplicate = confirmNameReuse(singleName.value);
      if (!duplicate.proceed) return;
      if (preview.changed && !window.confirm(`Nama akan digunakan sebagai:\n${preview.name}\n\nLanjutkan dengan hasil normalisasi ini?`)) return;
      const assignment = selectDistributionPic($('#single-pic'));
      if (assignment.cancelled) { singleError.textContent = 'Simpan PIC baru terlebih dahulu atau pilih PIC yang sudah tersedia.'; return; }
      const id = Core.nextGuestId(usedIds());
      const normalized = addGuest(id, singleName.value, singlePhone.value, assignment.pic);
      const addedItem = invitations.at(-1);
      singleName.value = '';
      singlePhone.value = '';
      $('#single-pic').value = '';
      singlePreview.textContent = 'Nama akan digunakan persis setelah trim dan normalisasi Unicode NFC.';
      renderInvitations();
      await createUrlsFor([addedItem], `URL siap untuk ${normalized.name}.`);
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
      for (const rawName of rawNames) if (findNameMatches(rawName).length) {
        const action = window.prompt(`Nama sudah terdaftar: ${Core.normalizeGuestName(rawName).name}. Ketik UPDATE untuk membuka daftar undangan, BARU untuk mengizinkan penerima berbeda, atau kosongkan untuk membatalkan.`);
        if (action?.trim().toLocaleUpperCase() === 'UPDATE') { window.dispatchEvent(new CustomEvent('dashboard-open-guests')); throw new Error('Pilih undangan existing pada daftar penerima untuk memperbarui kontak.'); }
        if (action?.trim().toLocaleUpperCase() !== 'BARU' || !window.confirm(`Buat undangan terpisah untuk ${Core.normalizeGuestName(rawName).name}?`)) throw new Error('Penambahan dibatalkan untuk mencegah duplikasi.');
      }
      const seenNames = new Set();
      for (const rawName of rawNames) {
        const key = Core.normalizeGuestName(rawName).name.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
        if (seenNames.has(key)) throw new Error('Nama duplikat dalam daftar banyak nama. Pisahkan atau hapus duplikasi sebelum melanjutkan.');
        seenNames.add(key);
      }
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

  $('#add-bulk').addEventListener('click', async () => {
    if (!bulkPreview) return;
    const ids = usedIds();
    if (invitations.length + bulkPreview.length > Core.MAX_INVITATIONS || bulkPreview.some((item) => ids.has(item.guestId))) {
      bulkPreview = null;
      $('#add-bulk').disabled = true;
      $('#bulk-count').textContent = 'Daftar berubah sejak pratinjau. Buat pratinjau ulang.';
      return;
    }
    if (bulkPreview.some((item) => item.changed) && !window.confirm('Nama pada pratinjau berbeda dari input karena trim atau normalisasi NFC. Lanjutkan dengan nama hasil pratinjau?')) return;
    let assignment;
    try { assignment = selectDistributionPic($('#bulk-pic')); }
    catch (error) { $('#bulk-count').textContent = error.message; return; }
    if (assignment.cancelled) { $('#bulk-count').textContent = 'Simpan PIC baru terlebih dahulu atau pilih PIC yang sudah tersedia.'; return; }
    const added = bulkPreview.map((item) => ({ guestId: item.guestId, guestName: item.guestName, distributionPic: assignment.pic, invitationUrl: '' }));
    invitations.push(...added);
    $('#bulk-names').value = '';
    $('#bulk-pic').value = '';
    $('#bulk-preview').hidden = true;
    $('#bulk-count').textContent = '';
    $('#add-bulk').disabled = true;
    bulkPreview = null;
    renderInvitations();
    await createUrlsFor(added, `URL siap untuk ${added.length} penerima.`);
  });

  $('#import-file').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    const previewElement = $('#import-preview');
    const addButton = $('#add-import');
    $('#import-error').textContent = '';
    previewElement.hidden = true;
    previewElement.replaceChildren();
    $('#import-pic-warnings').replaceChildren();
    addButton.disabled = true;
    importPreview = null;
    importInactivePics = [];
    importReady = false;
    $('#import-ack-wrap')?.remove();
    if (!file) return;
    if (file.size > 1024 * 1024) {
      $('#import-error').textContent = 'File CSV/Excel maksimal 1 MB.';
      return;
    }
    try {
      let csvText;
      const buffer = await file.arrayBuffer();
      const fileExtension = file.name.match(/\.[^.]+$/u)?.[0]?.toLowerCase() || '';
      if (['.xls', '.xlsx', '.xlsm', '.xlsb', '.xlt', '.xltx', '.xltm'].includes(fileExtension)) {
        let binary = '';
        const bytes = new Uint8Array(buffer);
        for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        const headers = { 'Content-Type': 'application/json' };
        if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
        const response = await fetch(Core.adminPath('/api/admin/guests/import-preview'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers, body: JSON.stringify({ excelBase64: btoa(binary), fileExtension }) });
        const parsed = await response.json();
        if (!response.ok || typeof parsed.csvText !== 'string') throw new Error(parsed.error || 'Excel tidak dapat diproses.');
        csvText = parsed.csvText;
      } else {
        try { csvText = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
        catch { throw new Error('File harus menggunakan encoding UTF-8 yang valid.'); }
      }
      importPreview = Core.previewImport(csvText, [...invitations, ...[...registeredIds].map((guestId) => ({ guestId }))]);
      const duplicate = importPreview.find((item) => findNameMatches(item.guestName).length);
      if (duplicate) {
        const action = window.prompt(`Nama sudah terdaftar: ${duplicate.guestName}. Ketik UPDATE untuk memakai Impor Cerdas, BARU untuk membuat penerima terpisah, atau kosongkan untuk membatalkan.`);
        if (action?.trim().toLocaleUpperCase() === 'UPDATE') { window.dispatchEvent(new CustomEvent('dashboard-open-smart-import')); throw new Error('Gunakan Impor Cerdas untuk memperbarui undangan existing.'); }
        if (action?.trim().toLocaleUpperCase() !== 'BARU' || !window.confirm(`Buat undangan terpisah untuk ${duplicate.guestName}?`)) throw new Error('Impor dibatalkan untuk mencegah duplikasi.');
      }
      const picPreviewHeaders = { 'Content-Type': 'application/json' };
      if (csrfToken) picPreviewHeaders['X-CSRF-Token'] = csrfToken;
      const picPreviewResponse = await fetch(Core.adminPath('/api/admin/distribution/import-preview'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: picPreviewHeaders, body: JSON.stringify({ names: importPreview.map((item) => item.distributionPic).filter(Boolean) }) });
      const picPreviewBody = await picPreviewResponse.json();
      if (!picPreviewResponse.ok) throw new Error(picPreviewBody.error || 'Status PIC pada file tidak dapat diperiksa.');
      importInactivePics = Array.isArray(picPreviewBody.inactivePics) ? picPreviewBody.inactivePics : [];
      renderInactivePicChoices();
      renderPreviewTable(previewElement, importPreview, ['ID', 'Nama Perusahaan', 'PIC', 'No Telp', 'Pemeriksaan']);
      const hasChanges = importPreview.some((item) => item.changed);
      if (hasChanges) {
        const label = document.createElement('label');
        label.id = 'import-ack-wrap';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = 'import-ack';
        checkbox.className = 'normalization-check';
        checkbox.addEventListener('change', updateImportReady);
        label.append(checkbox, document.createTextNode(' Saya telah memeriksa perubahan nama trim/NFC pada pratinjau.'));
        previewElement.after(label);
      }
      updateImportReady();
      addButton.textContent = `Tambahkan ${importPreview.length} & Buat URL`;
    } catch (error) {
      $('#import-error').textContent = error.message;
    }
  });

  async function downloadImportTemplate(format) {
    const response = await fetch(Core.adminPath(`/api/admin/distribution-template?format=${format}`), { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) throw new Error('Template tidak dapat diunduh.');
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a'); link.href = url; link.download = `template-distribusi-undangan.${format}`; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  $('#download-import-template').addEventListener('click', () => { void downloadImportTemplate('csv').catch((error) => { $('#import-error').textContent = error.message; }); });
  $('#download-import-template-xlsx').addEventListener('click', () => { void downloadImportTemplate('xlsx').catch((error) => { $('#import-error').textContent = error.message; }); });

  $('#add-import').addEventListener('click', async () => {
    if (!importPreview) return;
    const ids = usedIds();
    if (invitations.length + importPreview.length > Core.MAX_INVITATIONS || importPreview.some((item) => ids.has(item.guestId))) {
      importPreview = null;
      $('#add-import').disabled = true;
      $('#import-error').textContent = 'Daftar berubah sejak pratinjau. Pilih ulang file untuk memvalidasi kembali.';
      return;
    }
    const picChoices = [...document.querySelectorAll('#import-pic-warnings select[data-inactive-pic-id]')].map((select) => ({ id: select.dataset.inactivePicId, action: select.value }));
    const safePicChoices = picChoices.filter((choice) => choice.action !== 'unassigned');
    const actionByPic = new Map(importInactivePics.map((pic) => [Core.normalizeDistributionPicName(pic.name).normalizedName, picChoices.find((choice) => choice.id === pic.id)?.action]));
    const imported = importPreview.map((item) => {
      const normalizedPic = item.distributionPic ? Core.normalizeDistributionPicName(item.distributionPic).normalizedName : '';
      const action = actionByPic.get(normalizedPic);
      const distributionPic = action === 'unassigned' ? '' : item.distributionPic || '';
      return {
        guestId: item.guestId,
        guestName: item.guestName,
        phoneNumber: item.phoneNumber || '',
        distributionPic,
        inactivePicChoices: safePicChoices,
        invitationUrl: ''
      };
    });
    invitations.push(...imported);
    $('#import-file').value = '';
    $('#import-preview').hidden = true;
    $('#import-preview').replaceChildren();
    $('#import-pic-warnings').replaceChildren();
    $('#import-ack-wrap')?.remove();
    $('#add-import').disabled = true;
    $('#import-error').textContent = '';
    importPreview = null;
    importInactivePics = [];
    importReady = false;
    renderInvitations();
    await createUrlsFor(imported, `URL siap untuk ${imported.length} penerima. Caption siap dipreview atau dibagikan.`, { inactivePicChoices: safePicChoices });
  });

  function createRowButton(label, action, disabled = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button button-secondary table-action row-button';
    if (label === 'Hapus') button.classList.add('button-danger');
    button.textContent = label;
    button.disabled = disabled;
    button.addEventListener('click', action);
    return button;
  }

  function renderInvitations() {
    const query = $('#search-name').value.trim().normalize('NFC').toLocaleLowerCase();
    rowsElement.replaceChildren();
    const visible = invitations.filter((item) => [item.guestName, item.guestId, item.phoneNumber].some((value) => String(value || '').normalize('NFC').toLocaleLowerCase().includes(query)));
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
      if (item.phoneNumber) {
        const phone = document.createElement('small');
        phone.className = 'field-note';
        phone.textContent = `WhatsApp: +${item.phoneNumber}`;
        nameCell.append(document.createElement('br'), phone);
      }
      const statusCell = document.createElement('td');
      statusCell.className = 'status-cell';
      const status = document.createElement('span');
      status.className = 'status-label';
      status.textContent = item.invitationUrl ? 'URL nama dibuat · personal' : 'Menunggu URL';
      statusCell.append(status);
      if (item.invitationUrl && item.expiresAt) {
        const expiry = document.createElement('small');
        const expired = Date.parse(item.expiresAt) <= Date.now();
        expiry.className = expired ? 'url-expiry-status url-expiry-status-expired' : 'url-expiry-status url-expiry-status-active';
        expiry.textContent = `${expired ? 'Kedaluwarsa' : 'Aktif'} · ${new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Makassar' }).format(new Date(item.expiresAt))} WITA`;
        statusCell.append(expiry);
      }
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
      if (item.invitationUrl) {
        actions.append(createRowButton('Salin URL', () => copyUrl(item), isGenerating));
        for (const [label, action] of [['Preview Caption', 'preview'], ['Salin Caption', 'copy'], ['Bagikan WhatsApp', 'share']]) {
          actions.append(createRowButton(label, (event) => { void handleCaptionAction(item, action, event.currentTarget); }, isGenerating));
        }
      }
      actions.append(createRowButton('Edit Nama', () => openEdit(item), isGenerating));
      actions.append(createRowButton('Hapus', (event) => { void removeGuest(item, event.currentTarget); }, isGenerating));
      row.append(idCell, nameCell, statusCell, actions);
      rowsElement.append(row);
    }
    updateActions();
  }

  async function handleCaptionAction(item, action, button) {
    const popup = action === 'share' ? (whatsappWindow?.closed ? (whatsappWindow = null) : whatsappWindow) || (whatsappWindow = window.open('about:blank', 'infinity8-whatsapp')) : null;
    if (action === 'share' && !popup) { showToast('Browser memblokir tab WhatsApp. Izinkan pop-up atau salin caption secara manual.'); return; }
    if (popup) popup.opener = null;
    button.disabled = true;
    try {
      const response = await fetch(Core.adminPath(`/api/admin/whatsapp-captions?guestId=${encodeURIComponent(item.guestId)}`), { credentials: 'same-origin', cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Caption tidak tersedia.');
      const caption = body.invitations[0];
      if (!caption) throw new Error('Data undangan tidak ditemukan.');
      if (action !== 'preview' && !caption.caption) throw new Error(caption.warning || 'URL belum siap dibagikan.');
      if (action === 'preview') {
        $('#whatsapp-caption-warning').textContent = caption.warning || `Caption untuk ${caption.guest_name}.`;
        $('#whatsapp-caption-body').textContent = caption.caption || '';
        $('#whatsapp-caption-body').hidden = !caption.caption;
        $('#whatsapp-caption-copy').disabled = !caption.caption;
        $('#whatsapp-caption-share').disabled = !caption.share_url;
        $('#whatsapp-caption-share').dataset.phone = caption.phone_number || '';
        $('#whatsapp-caption-share').dataset.guestUuid = item.guestUuid || '';
        $('#whatsapp-caption-share').dataset.guestName = item.guestName || caption.guest_name || '';
        $('#whatsapp-caption-fallback').hidden = !caption.caption;
        window.dispatchEvent(new CustomEvent('manager-caption-preview', { detail: {
          id: item.guestUuid || '', guest_name: caption.guest_name || item.guestName || '', caption: caption.caption || '',
          phone_number: caption.phone_number || '', share_url: caption.share_url || ''
        } }));
        $('#whatsapp-caption-dialog').showModal();
      } else if (action === 'copy') {
        await copyText(caption.caption);
        try { await markDistributionActivity(item, 'copy_caption'); }
        catch (error) { showToast(`Caption berhasil disalin, tetapi status Terkirim gagal disimpan: ${error.message}`); return; }
        showToast('Caption berhasil disalin. Undangan otomatis ditandai Terkirim.');
      }
      else {
        popup.location.replace(createWhatsAppShareUrl(caption.phone_number, caption.caption));
        await markDistributionActivity(item, 'whatsapp_open');
        showToast(`Chat WhatsApp dibuka untuk ${item.guestName}. Tidak ada pesan yang dikirim otomatis.`);
      }
    } catch (error) { showToast(error.message); }
    finally { button.disabled = false; }
  }

  function createWhatsAppShareUrl(phone, caption) {
    const url = new URL('https://web.whatsapp.com/send');
    const params = new URLSearchParams();
    if (phone) params.set('phone', phone);
    params.set('text', caption);
    url.search = params.toString();
    return url.toString();
  }

  async function markDistributionActivity(item, source) {
    if (!item?.guestUuid) throw new Error('ID undangan tidak tersedia untuk memperbarui status distribusi.');
    const response = await fetch(Core.adminPath('/api/admin/distribution/status'), { method: 'PATCH', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken }, body: JSON.stringify({ ids: [item.guestUuid], sent: true, source }) });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || 'Status belum tersimpan.');
    window.dispatchEvent(new Event('manager-distribution-refresh'));
    return body;
  }

  async function copyUrl(item) {
    try {
      await copyText(item.invitationUrl);
      if (!item.guestUuid) throw new Error('URL disalin, tetapi ID undangan tidak tersedia untuk memperbarui status.');
      await markDistributionActivity(item, 'copy_url');
      showToast(`URL berhasil disalin. ${item.guestName} ditandai Terkirim sebagai penanda operasional internal.`);
      window.dispatchEvent(new Event('manager-distribution-refresh'));
    } catch (error) {
      showToast(error.message === 'Clipboard tidak tersedia.' ? 'URL gagal disalin; status undangan tidak diubah.' : error.message || 'Penyalinan gagal.');
    }
  }

  async function copyText(value) {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const temporary = document.createElement('textarea');
      temporary.value = value;
      temporary.setAttribute('readonly', '');
      temporary.className = 'clipboard-fallback';
      document.body.append(temporary);
      temporary.select();
      const copied = document.execCommand('copy');
      temporary.remove();
      if (!copied) throw new Error('Clipboard tidak tersedia.');
    }
  }

  async function removeGuest(item, button) {
    if (isGenerating || item.isDeleting) return;
    const persisted = Boolean(item.invitationUrl || item.recovered || registeredIds.has(item.guestId));
    const warning = persisted
      ? `Nonaktifkan undangan ${item.guestName}? URL ini tidak dapat digunakan lagi. Riwayat RSVP dan ucapan terkait tetap tersimpan.`
      : `Hapus ${item.guestName} dari daftar sebelum disimpan?`;
    if (!window.confirm(warning)) return;
    item.isDeleting = true;
    if (button) button.disabled = true;
    if (persisted) {
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
        const response = item.guestUuid
          ? await fetch(Core.adminPath('/api/admin/guests/delete'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers, body: JSON.stringify({ ids: [item.guestUuid] }) })
          : await fetch(Core.adminPath(`/api/admin/guests/${encodeURIComponent(item.guestId)}`), { method: 'DELETE', credentials: 'same-origin', cache: 'no-store', headers, body: '{}' });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'Undangan tidak dapat dihapus.');
      } catch (error) { item.isDeleting = false; if (button) button.disabled = false; showToast(error.message); return; }
    }
    const index = invitations.indexOf(item);
    if (index >= 0) invitations.splice(index, 1);
    registeredIds.delete(item.guestId);
    recoverableGuests = recoverableGuests.filter((guest) => guest.guestId !== item.guestId);
    renderInvitations();
    if (persisted) await loadConfig();
    showToast(persisted ? 'Undangan dinonaktifkan. Riwayat RSVP dan ucapan tetap tersimpan.' : 'Undangan dihapus dari daftar.');
  }

  function openEdit(item) {
    if (item.recovered && !item.invitationUrl) {
      showToast('Buat ulang URL terdaftar sebelum mengubah nama agar tautan lama tetap terpetakan.');
      return;
    }
    editId = item.guestId;
    editName.value = item.guestName;
    editError.textContent = '';
    editWarning.textContent = item.invitationUrl
      ? 'Perubahan nama akan membuat slug URL terbaru. URL lama tetap menjadi alias menuju penerima yang sama sampai masa berlakunya berakhir.'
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
        editError.textContent = 'Konfigurasi server belum tersedia. Nama dan URL lama tidak diubah.';
        return;
      }
      const approved = window.confirm('Perbarui nama penerima dan buat URL nama yang baru? URL sebelumnya tetap aktif sebagai alias sampai kedaluwarsa.');
      if (!approved) return;
      const previousCode = new URL(item.invitationUrl).pathname.split('/').at(-1);
      const result = await generateGuests([{ guestId: item.guestId, guestName: normalized.name, previousCode }]);
      if (!result) return;
      const replacement = result[0];
      item.guestName = replacement.guestName;
      item.invitationUrl = replacement.invitationUrl;
      item.expiresAt = replacement.expiresAt;
      editDialog.close();
      renderInvitations();
      showToast('Nama diperbarui dan URL baru dibuat.');
      return;
    }

    item.guestName = normalized.name;
    editDialog.close();
    renderInvitations();
  });

  async function generateGuests(guests, { inactivePicChoices = [] } = {}) {
    if (isGenerating) return null;
    isGenerating = true;
    updateActions();
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
      const response = await fetch(Core.adminPath('/api/generate'), {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
        body: JSON.stringify({ guests, inactivePicChoices })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Token tidak dapat dibuat.');
      if (!Array.isArray(body.invitations) || body.invitations.length !== guests.length) throw new Error('Hasil URL tidak lengkap.');
      if (serverConfig.databaseConfigured && body.createdCount + body.recoveredCount !== guests.length) throw new Error('Jumlah registry dan hasil URL tidak cocok.');
      const expected = new Map(guests.map((guest) => [guest.guestId, guest.guestName]));
      const received = new Set();
      for (const result of body.invitations) {
        let url;
        try { url = new URL(result.invitationUrl); } catch { throw new Error('Hasil URL tidak cocok dengan daftar.'); }
        if (!expected.has(result.guestId) || expected.get(result.guestId) !== result.guestName || received.has(result.guestId)
          || url.origin !== serverConfig.publicOrigin || !/^\/u\/[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(url.pathname) || url.search || url.hash) {
          throw new Error('Hasil URL tidak cocok dengan daftar.');
        }
        received.add(result.guestId);
      }
      if (received.size !== expected.size) throw new Error('Hasil URL tidak lengkap.');
      return body.invitations;
    } catch (error) {
      showToast(error.message);
      await loadConfig();
      return null;
    } finally {
      isGenerating = false;
      updateActions();
    }
  }

  async function createUrlsFor(items, successMessage, options = {}) {
    const pending = items.filter((item) => !item.invitationUrl);
    if (!pending.length) return;
    if (!serverConfig.canGenerate) {
      showToast('Nama ditambahkan. URL otomatis belum tersedia; periksa koneksi atau konfigurasi server.');
      renderInvitations();
      return;
    }
    const inactivePicChoices = options.inactivePicChoices || [...new Map(pending.flatMap((item) => item.inactivePicChoices || []).map((choice) => [choice.id, choice])).values()];
    const created = await generateGuests(pending.map(({ guestId, guestName, phoneNumber, distributionPic }) => ({ guestId, guestName, ...(phoneNumber ? { phoneNumber } : {}), distributionPic: distributionPic || '' })), { inactivePicChoices });
    if (!created) { renderInvitations(); return; }
    const byId = new Map(created.map((result) => [result.guestId, result]));
    for (const item of pending) {
      const result = byId.get(item.guestId);
      if (result) Object.assign(item, { guestUuid: result.guestUuid || item.guestUuid || '', guestName: result.guestName, phoneNumber: result.phoneNumber || item.phoneNumber || '', invitationUrl: result.invitationUrl, expiresAt: result.expiresAt });
    }
    await loadConfig();
    renderInvitations();
    showToast(successMessage);
  }

  generateButton.addEventListener('click', async () => {
    const pending = invitations.filter((item) => !item.invitationUrl);
    if (!pending.length || !serverConfig.canGenerate) return;
    generateButton.disabled = true;
    await createUrlsFor(pending, `${pending.length} URL personal siap dibagikan.`);
  });

  recoverButton.addEventListener('click', () => {
    const existing = new Set(invitations.map((item) => item.guestId));
    const candidates = recoverableGuests.filter((guest) => !existing.has(guest.guestId));
    if (!candidates.length) return;
    if (invitations.length + candidates.length > Core.MAX_INVITATIONS) {
      showToast('Daftar halaman akan melebihi 150 baris. Ekspor daftar saat ini terlebih dahulu.');
      return;
    }
    if (!window.confirm(`Tambahkan ${candidates.length} undangan terdaftar ke daftar halaman? URL lama tetap berlaku. Membuat URL nama tidak menambah tamu registry.`)) return;
    for (const guest of candidates) invitations.push({ guestUuid: guest.guestUuid || '', guestId: guest.guestId, guestName: guest.guestName, phoneNumber: guest.phoneNumber || '', invitationUrl: '', recovered: true });
    renderInvitations();
    showToast(`${candidates.length} undangan terdaftar siap dibuat ulang URL-nya.`);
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

  let invitationSearchTimer = 0;
  const runInvitationSearch = () => { window.clearTimeout(invitationSearchTimer); renderInvitations(); };
  $('#search-name').addEventListener('input', () => { window.clearTimeout(invitationSearchTimer); invitationSearchTimer = window.setTimeout(renderInvitations, 300); });
  $('#search-name').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); runInvitationSearch(); } });
  $('#search-name-button').addEventListener('click', runInvitationSearch);
  window.addEventListener('manager-data-reset', async (event) => {
    if (!['invitations', 'all'].includes(event.detail?.category)) return;
    invitations.splice(0);
    registeredIds.clear();
    recoverableGuests = [];
    bulkPreview = null;
    importPreview = null;
    importReady = false;
    $('#search-name').value = '';
    $('#bulk-preview').replaceChildren();
    $('#import-preview').replaceChildren();
    $('#registered-search').value = '';
    renderInvitations();
    await loadConfig();
  });
  renderInvitations();
  $('#auth-checking').hidden = false;
  loginPanel.hidden = true;
  managerContent.hidden = true;
  $('#logout-button').hidden = true;
  initializeAuthentication();
})();
