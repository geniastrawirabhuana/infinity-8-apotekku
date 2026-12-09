'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createEventPool } = require('../lib/event-db');
const { createPublicInvitationManagerServer } = require('../lib/invitation-manager-public-server');
const { createManagerAuth, hashPassword } = require('../lib/invitation-manager-auth');
const { buildXlsx } = require('../lib/xlsx-workbook');
const { buildNamespaceXlsx } = require('./helpers/namespace-xlsx-fixture');

const databaseUrl = process.env.TEST_DATABASE_URL;
const secret = crypto.randomBytes(32).toString('hex');
const sessionSecret = crypto.randomBytes(32).toString('hex');

test('WO-069 smart import is idempotent, non-destructive, transactional and isolated', { skip: !databaseUrl && 'Set TEST_DATABASE_URL for isolated PostgreSQL test.' }, async (t) => {
  const url = new URL(databaseUrl);
  assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.port, '55433'); assert.equal(url.pathname, '/infinity8_test');
  const pool = createEventPool(databaseUrl);
  await pool.query('TRUNCATE rsvp_idempotency, direct_rsvp_idempotency, admin_audit_logs, guestbook_messages, rsvp_responses, guest_token_claims, invitation_short_links, invitation_slug_reservations, guests RESTART IDENTITY CASCADE');
  await pool.query('UPDATE distribution_pics SET is_active = true');
  const username = `wo069-${crypto.randomBytes(8).toString('hex')}`;
  const server = createPublicInvitationManagerServer({ pool, secret, publicBaseUrl: 'http://localhost:3000', username,
    passwordHash: hashPassword('wo069-synthetic-password-32'), sessionSecret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, method = 'GET', body, cookie, csrf) => {
    const headers = { Origin: origin };
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; if (csrf) headers['X-CSRF-Token'] = csrf; }
    if (cookie) headers.Cookie = cookie;
    return fetch(origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  };
  try {
    const loginResponse = await request('/api/auth/login', 'POST', { username, password: 'wo069-synthetic-password-32' });
    assert.equal(loginResponse.status, 200);
    const cookie = loginResponse.headers.get('set-cookie').split(';', 1)[0];
    const csrf = (await loginResponse.json()).csrfToken;
    const preview = async (csv) => {
      const response = await request('/api/admin/guests/import-preview-smart', 'POST', { csv }, cookie, csrf);
      assert.equal(response.status, 200, await response.clone().text()); return response.json();
    };
    const confirm = async (csv, view, { fieldActions = [], excludedRows = [], resolutions = [] } = {}) => {
      const resolvedExpected = view.rows.map((row) => {
        if (excludedRows.includes(row.rowNumber)) return ['EXCLUDED', null, null];
        if (row.action === 'CONFLICT' && resolutions.some((item) => item.rowNumber === row.rowNumber && item.choice === 'exclude')) return ['EXCLUDED', null, null];
        if (!row.guestUuid) return [row.action, null, row.changes || null];
        const selected = Object.fromEntries(fieldActions.filter((item) => item.rowNumber === row.rowNumber).map((item) => [item.field, item.action]));
        const changes = { pic: null, phoneNumber: null };
        for (const field of ['pic', 'phoneNumber']) {
          const old = field === 'pic' ? row.picExisting || '' : row.phoneExisting || '';
          const incoming = field === 'pic' ? row.pic : row.phoneNumber;
          const selection = selected[field] || 'keep';
          const value = selection === 'keep' ? old : selection === 'clear' ? '' : incoming;
          if (value !== old) changes[field] = { old, new: value, action: selection };
        }
        return [changes.pic || changes.phoneNumber ? 'UPDATE' : 'UNCHANGED', row.guestUuid, changes];
      });
      const expected = view.rows.map((row) => [row.action, row.guestUuid || null, row.changes || null, row.picExisting ?? null, row.phoneExisting ?? null, row.matches?.map((match) => [match.id, match.guestId, match.phoneNumber || '', match.pic || '']) || []]);
      return request('/api/admin/guests/import', 'POST', { csv, smart: true, expected, resolvedExpected, fieldActions, excludedRows, resolutions }, cookie, csrf);
    };

    const concurrentCsv = 'Nama Perusahaan,PIC,No Telp\nWO069 Concurrent,,08123456789\n';
    const [concurrentA, concurrentB] = await Promise.all([preview(concurrentCsv), preview(concurrentCsv)]);
    const [commitA, commitB] = await Promise.all([confirm(concurrentCsv, concurrentA), confirm(concurrentCsv, concurrentB)]);
    assert.equal([commitA, commitB].filter((response) => response.status === 200).length, 1, `${commitA.status} ${await commitA.clone().text()} | ${commitB.status} ${await commitB.clone().text()}`);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM guests WHERE guest_name='WO069 Concurrent'")).rows[0].n, 1);
    const concurrentGuest = (await pool.query("SELECT id FROM guests WHERE guest_name='WO069 Concurrent'")).rows[0].id;
    await pool.query('DELETE FROM invitation_short_links WHERE guest_ref=$1', [concurrentGuest]);
    await pool.query('DELETE FROM invitation_slug_reservations WHERE guest_ref=$1', [concurrentGuest]);
    await pool.query('DELETE FROM guest_token_claims WHERE guest_ref=$1', [concurrentGuest]);
    await pool.query('DELETE FROM guests WHERE id=$1', [concurrentGuest]);

    const bulkCsv = ['Nama Perusahaan,PIC,No Telp', ...Array.from({ length: 150 }, (_, i) => `WO069 Guest ${String(i + 1).padStart(3, '0')},PIC Initial,0812345${String(i).padStart(5, '0')}`)].join('\n');
    const firstPreview = await preview(bulkCsv); assert.equal(firstPreview.counts.NEW, 150);
    const firstImport = await confirm(bulkCsv, firstPreview); assert.equal(firstImport.status, 200, await firstImport.clone().text());
    const firstReport = await firstImport.json();
    assert.equal(firstReport.created.length, 150);
    assert.match(firstReport.created[0].invitationUrl, /^http:\/\/localhost:3000\/u\//u);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM invitation_short_links s JOIN guests g ON g.id=s.guest_ref WHERE g.invitation_status <> \'void\'')).rows[0].n, 150);
    const unchangedTimestamp = (await pool.query("SELECT max(updated_at) AS ts FROM guests WHERE invitation_status <> 'void'")).rows[0].ts;
    for (let index = 0; index < 3; index += 1) {
      const same = await preview(bulkCsv); assert.equal(same.counts.UNCHANGED, 150);
      const repeated = await confirm(bulkCsv, same, { fieldActions: same.rows.flatMap((row) => ['pic', 'phoneNumber'].map((field) => ({ rowNumber: row.rowNumber, field, action: 'keep' }))) });
      assert.equal(repeated.status, 200, await repeated.clone().text()); assert.equal((await repeated.json()).updated.length, 0);
      assert.equal((await pool.query("SELECT max(updated_at) AS ts FROM guests WHERE invitation_status <> 'void'")).rows[0].ts.toISOString(), unchangedTimestamp.toISOString());
    }
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM guests WHERE invitation_status <> \'void\'')).rows[0].n, 150);

    const generatedResponse = await request('/api/generate', 'POST', { guests: [{ guestId: 'G001', guestName: 'WO069 Guest 001' }] }, cookie, csrf);
    assert.equal(generatedResponse.status, 200, await generatedResponse.clone().text());
    const generated = (await generatedResponse.json()).invitations[0];
    const before = (await pool.query(`SELECT g.id::text AS id,g.guest_id,g.guest_name,g.phone_number,g.distribution_pic_id::text AS pic_id,g.distribution_pic,
      (SELECT code FROM invitation_short_links WHERE guest_ref=g.id AND is_primary) AS code,
      (SELECT expires_at FROM invitation_short_links WHERE guest_ref=g.id AND is_primary) AS expires_at FROM guests g WHERE g.id=$1`, [generated.guestUuid])).rows[0];
    await pool.query("UPDATE guests SET distribution_status='sent', distribution_sent_at=now() WHERE id=$1", [generated.guestUuid]);
    await pool.query("INSERT INTO rsvp_responses (guest_ref,attendance_status,guest_count) VALUES ($1,'attending',2)", [generated.guestUuid]);
    await pool.query("INSERT INTO guestbook_messages (guest_ref,guest_name,message,status) VALUES ($1,'WO069 Guest 001','WO069 preservation','published')", [generated.guestUuid]);
    const sentBefore = (await pool.query('SELECT distribution_sent_at FROM guests WHERE id=$1', [generated.guestUuid])).rows[0].distribution_sent_at;
    const changedPicCsv = 'Nama Perusahaan,PIC,No Telp\nWO069 Guest 001,PIC Changed,\n';
    const changedPicPreview = await preview(changedPicCsv); assert.equal(changedPicPreview.counts.UPDATE, 1);
    const picUpdate = await confirm(changedPicCsv, changedPicPreview, { fieldActions: [{ rowNumber: 2, field: 'pic', action: 'use' }, { rowNumber: 2, field: 'phoneNumber', action: 'keep' }] });
    assert.equal(picUpdate.status, 200, await picUpdate.clone().text());
    let after = (await pool.query(`SELECT g.id::text AS id,g.guest_id,g.phone_number,g.distribution_pic,g.distribution_status,g.distribution_sent_at,
      (SELECT code FROM invitation_short_links WHERE guest_ref=g.id AND is_primary) AS code,
      (SELECT expires_at FROM invitation_short_links WHERE guest_ref=g.id AND is_primary) AS expires_at FROM guests g WHERE g.id=$1`, [generated.guestUuid])).rows[0];
    assert.equal(after.distribution_pic, 'PIC Changed'); assert.equal(after.distribution_status, 'sent'); assert.equal(after.distribution_sent_at.toISOString(), sentBefore.toISOString());
    assert.equal(after.id, before.id); assert.equal(after.guest_id, before.guest_id); assert.equal(after.code, before.code); assert.equal(after.expires_at.toISOString(), before.expires_at.toISOString());

    const changedPhoneCsv = 'Nama Perusahaan,PIC,No Telp\nWO069 Guest 001,,089876543210\n';
    const changedPhonePreview = await preview(changedPhoneCsv);
    const phoneUpdate = await confirm(changedPhoneCsv, changedPhonePreview, { fieldActions: [{ rowNumber: 2, field: 'pic', action: 'keep' }, { rowNumber: 2, field: 'phoneNumber', action: 'use' }] });
    assert.equal(phoneUpdate.status, 200, await phoneUpdate.clone().text());
    after = (await pool.query(`SELECT g.id::text AS id,g.guest_id,g.phone_number,g.distribution_status,g.distribution_sent_at,
      (SELECT code FROM invitation_short_links WHERE guest_ref=g.id AND is_primary) AS code,
      (SELECT expires_at FROM invitation_short_links WHERE guest_ref=g.id AND is_primary) AS expires_at FROM guests g WHERE g.id=$1`, [generated.guestUuid])).rows[0];
    assert.equal(after.phone_number, '6289876543210'); assert.equal(after.distribution_status, 'not_sent'); assert.equal(after.distribution_sent_at, null);
    assert.equal(after.id, before.id); assert.equal(after.guest_id, before.guest_id); assert.equal(after.code, before.code); assert.equal(after.expires_at.toISOString(), before.expires_at.toISOString());
    await pool.query("UPDATE guests SET distribution_status='sent',distribution_sent_at=now() WHERE id=$1", [generated.guestUuid]);
    const formatOnlySentAt = (await pool.query('SELECT distribution_sent_at FROM guests WHERE id=$1', [generated.guestUuid])).rows[0].distribution_sent_at;
    const formatOnlyCsv = 'Nama Perusahaan,PIC,No Telp\nWO069 Guest 001,PIC Changed,+62 (898) 7654-3210\n';
    const formatOnlyPreview = await preview(formatOnlyCsv); assert.equal(formatOnlyPreview.counts.UNCHANGED, 1);
    const formatOnlyConfirm = await confirm(formatOnlyCsv, formatOnlyPreview); assert.equal(formatOnlyConfirm.status, 200, await formatOnlyConfirm.clone().text());
    const formatOnlyAfter = (await pool.query('SELECT phone_number,distribution_status,distribution_sent_at FROM guests WHERE id=$1', [generated.guestUuid])).rows[0];
    assert.equal(formatOnlyAfter.phone_number, '6289876543210'); assert.equal(formatOnlyAfter.distribution_status, 'sent'); assert.equal(formatOnlyAfter.distribution_sent_at.toISOString(), formatOnlySentAt.toISOString());
    assert.equal((await pool.query('SELECT guest_count FROM rsvp_responses WHERE guest_ref=$1', [generated.guestUuid])).rows[0].guest_count, 2);
    assert.equal((await pool.query("SELECT message FROM guestbook_messages WHERE guest_ref=$1 AND message='WO069 preservation'", [generated.guestUuid])).rowCount, 1);

    const blankCsv = 'Nama Perusahaan,PIC,No Telp\nWO069 Guest 001,,\n';
    const blankPreview = await preview(blankCsv); assert.equal(blankPreview.counts.UNCHANGED, 1);
    const blankConfirm = await confirm(blankCsv, blankPreview, { fieldActions: [{ rowNumber: 2, field: 'pic', action: 'keep' }, { rowNumber: 2, field: 'phoneNumber', action: 'keep' }] });
    assert.equal(blankConfirm.status, 200, await blankConfirm.clone().text());
    const afterBlank = (await pool.query('SELECT phone_number,distribution_pic FROM guests WHERE id=$1', [generated.guestUuid])).rows[0];
    assert.equal(afterBlank.phone_number, '6289876543210'); assert.equal(afterBlank.distribution_pic, 'PIC Changed');
    const emptyPreview = await preview(blankCsv);
    const clearResult = await confirm(blankCsv, emptyPreview, { fieldActions: [{ rowNumber: 2, field: 'pic', action: 'clear' }, { rowNumber: 2, field: 'phoneNumber', action: 'clear' }] });
    assert.equal(clearResult.status, 200, await clearResult.clone().text());
    const cleared = (await pool.query('SELECT phone_number,distribution_pic,distribution_status FROM guests WHERE id=$1', [generated.guestUuid])).rows[0];
    assert.equal(cleared.phone_number, null); assert.equal(cleared.distribution_pic, null); assert.equal(cleared.distribution_status, 'not_sent');
    assert.ok((await pool.query("SELECT count(*)::int AS n FROM admin_audit_logs WHERE action='smart_import_update' AND target_id=$1", [generated.guestUuid])).rows[0].n >= 3);

    const duplicateCsv = 'Nama Perusahaan,PIC,No Telp\nBrand New Duplicate,PIC A,08123456789\nbrand   new duplicate,PIC B,08111111111\n';
    const duplicatePreview = await preview(duplicateCsv); assert.equal(duplicatePreview.counts.CONFLICT, 1);
    const duplicateExcluded = await confirm(duplicateCsv, duplicatePreview, { excludedRows: [2] }); assert.equal(duplicateExcluded.status, 200, await duplicateExcluded.clone().text());
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM guests WHERE lower(guest_name)=lower('Brand New Duplicate')")).rows[0].n, 0);
    await pool.query("INSERT INTO guests (guest_id,guest_name,invitation_status) VALUES ('VOID001','WO069 Voided','void')");
    const voidCsv = 'Nama Perusahaan,PIC,No Telp\nWO069 Voided,,\n';
    const voidPreview = await preview(voidCsv); assert.equal(voidPreview.counts.CONFLICT, 1);
    const voidExclude = await confirm(voidCsv, voidPreview, { excludedRows: [2] }); assert.equal(voidExclude.status, 200, await voidExclude.clone().text());
    assert.equal((await pool.query("SELECT invitation_status FROM guests WHERE guest_id='VOID001'")).rows[0].invitation_status, 'void');

    const inactivePic = `PIC Inactive ${crypto.randomBytes(3).toString('hex')}`;
    await pool.query('INSERT INTO distribution_pics (pic_name,normalized_name,is_active) VALUES ($1,$2,false)', [inactivePic, inactivePic.toLowerCase()]);
    const rollbackCsv = `Nama Perusahaan,PIC,No Telp\nWO069 Rollback New,,08123456789\nWO069 Rollback Failure,${inactivePic},08123456789\n`;
    const rollbackPreview = await preview(rollbackCsv);
    const rollback = await confirm(rollbackCsv, rollbackPreview);
    assert.equal(rollback.status, 409);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM guests WHERE guest_name='WO069 Rollback New'")).rows[0].n, 0);

    await pool.query("INSERT INTO guests (guest_id,guest_name) VALUES ('DUP201','WO069 Ambiguous'),('DUP202','WO069 Ambiguous')");
    const ambiguousCsv = 'Nama Perusahaan,PIC,No Telp\nWO069 Ambiguous,PIC Chosen,08123456789\n';
    const ambiguousPreview = await preview(ambiguousCsv); assert.equal(ambiguousPreview.counts.CONFLICT, 1); assert.equal(ambiguousPreview.rows[0].matches.length, 2);
    const ambiguousExclude = await confirm(ambiguousCsv, ambiguousPreview, { resolutions: [{ rowNumber: 2, choice: 'exclude' }] });
    assert.equal(ambiguousExclude.status, 200, await ambiguousExclude.clone().text());

    const oldWorkbook = buildXlsx([['Nama Perusahaan', 'PIC', 'No Telp'], ['WO069 Old Excel Template', 'PIC Excel', '08123456789']]);
    const xlsxResponse = await request('/api/admin/guests/import-preview', 'POST', { xlsxBase64: oldWorkbook.toString('base64'), fileExtension: '.xlsx', smartDistribution: true }, cookie, csrf);
    assert.equal(xlsxResponse.status, 200);
    const xlsxCsv = (await xlsxResponse.json()).csvText;
    assert.equal((await preview(xlsxCsv)).counts.NEW, 1);

    const compatibilityRows = (await pool.query(`SELECT guest_name,distribution_pic,phone_number FROM guests
      WHERE guest_name LIKE 'WO069 Guest %' ORDER BY guest_id LIMIT 111`)).rows;
    assert.equal(compatibilityRows.length, 111);
    const invitationCountBeforeCompatibilityImport = (await pool.query("SELECT count(*)::int AS n FROM guests WHERE invitation_status <> 'void'")).rows[0].n;
    const compatibilityXlsx = buildNamespaceXlsx([['Nama Perusahaan', 'PIC', 'No Telp'], ...compatibilityRows.map((row) => [row.guest_name, row.distribution_pic, row.phone_number])]);
    const smartXlsxResponse = await request('/api/admin/guests/import-preview', 'POST', { xlsxBase64: compatibilityXlsx.toString('base64'), fileExtension: '.xlsx', smartDistribution: true }, cookie, csrf);
    assert.equal(smartXlsxResponse.status, 200, await smartXlsxResponse.clone().text());
    const smartXlsxCsv = (await smartXlsxResponse.json()).csvText;
    const compatibilityPreview = await preview(smartXlsxCsv);
    assert.equal(compatibilityPreview.counts.UNCHANGED, 111);
    const compatibilityImport = await confirm(smartXlsxCsv, compatibilityPreview);
    assert.equal(compatibilityImport.status, 200, await compatibilityImport.clone().text());
    const compatibilityReport = await compatibilityImport.json();
    assert.equal(compatibilityReport.created.length, 0);
    assert.equal(compatibilityReport.updated.length, 0);
    assert.equal(compatibilityReport.unchanged.length, 111);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM guests WHERE invitation_status <> 'void'")).rows[0].n, invitationCountBeforeCompatibilityImport);
    const afterCompatibilityImport = (await pool.query(`SELECT g.guest_id,(SELECT code FROM invitation_short_links WHERE guest_ref=g.id AND is_primary) AS code
      FROM guests g WHERE g.id=$1`, [generated.guestUuid])).rows[0];
    assert.equal(afterCompatibilityImport.guest_id, before.guest_id);
    assert.equal(afterCompatibilityImport.code, before.code);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
});
