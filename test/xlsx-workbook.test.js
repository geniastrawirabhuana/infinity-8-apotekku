'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const SheetJS = require('xlsx');
const { buildXlsx, parseExcelGuestCsv, parseXlsxGuestCsv } = require('../lib/xlsx-workbook');

function excelFile(bookType, rows) {
  const workbook = SheetJS.utils.book_new();
  SheetJS.utils.book_append_sheet(workbook, SheetJS.utils.aoa_to_sheet(rows), 'Undangan');
  return SheetJS.write(workbook, { type: 'buffer', bookType });
}

test('invitation import accepts legacy XLS, XLSB and XLSX workbooks with the same name-column mapping', () => {
  const rows = [['Nama Penerima'], ['PT Contoh'], ['ApotekKU Cabang Bali']];
  const xls = parseExcelGuestCsv(excelFile('biff8', rows), '.xls');
  const xlsb = parseExcelGuestCsv(excelFile('xlsb', rows), '.xlsb');
  const xlsx = parseExcelGuestCsv(buildXlsx(rows), '.xlsx');
  assert.equal(xls, '"guestName"\r\n"PT Contoh"\r\n"ApotekKU Cabang Bali"');
  assert.equal(xlsb, xls);
  assert.equal(xlsx, xls);
  assert.equal(parseXlsxGuestCsv(buildXlsx(rows)), xls);
});

test('Excel import accepts company, PIC and phone template with 150 rows', () => {
  const rows = [['Nama Perusahaan', 'PIC', 'No Telp'], ...Array.from({ length: 150 }, (_, index) => [`Penerima ${index + 1}`, `PIC ${index % 5 + 1}`, `08123456${String(index).padStart(4, '0')}`])];
  const csv = parseExcelGuestCsv(excelFile('xlsx', rows), '.xlsx');
  assert.match(csv, /^"guestName","distributionPic","guestPhone"/u);
  assert.match(csv, /"Penerima 150","PIC 5","081234560149"/u);
  const manager = require('../lib/invitation-manager-core');
  const preview = manager.previewImport(csv);
  assert.equal(preview.length, 150);
  assert.equal(preview[0].phoneNumber, '6281234560000');
  assert.equal(preview[0].distributionPic, 'PIC 1');
});

test('Excel import rejects formula cells, unsupported extensions, and files above the upload limit', () => {
  const formula = SheetJS.utils.aoa_to_sheet([['Nama Penerima'], ['PT Contoh']]);
  formula.A2 = { t: 's', f: 'CONCAT("PT ","Contoh")', v: 'PT Contoh' };
  const workbook = SheetJS.utils.book_new();
  SheetJS.utils.book_append_sheet(workbook, formula, 'Undangan');
  const xlsx = SheetJS.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  assert.throws(() => parseExcelGuestCsv(xlsx, '.xlsx'), /rumus/u);
  assert.throws(() => parseExcelGuestCsv(Buffer.from('invalid'), '.ods'), /tidak didukung/u);
  assert.throws(() => parseExcelGuestCsv(Buffer.alloc(1_000_001), '.xls'), /terlalu besar/u);
});
