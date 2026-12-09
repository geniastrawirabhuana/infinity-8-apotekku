'use strict';

const { deflateRawSync, inflateRawSync } = require('node:zlib');
const path = require('node:path');
const SheetJS = require('xlsx');

const MAX_ARCHIVE_BYTES = 1_000_000;
const MAX_EXPANDED_BYTES = 2_000_000;

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipFiles(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, 'utf8');
    const source = Buffer.from(content, 'utf8');
    const compressed = deflateRawSync(source, { level: 6 });
    const crc = crc32(source);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(source.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    local.push(localHeader, nameBytes, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(source.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt32LE(offset, 42);
    central.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + compressed.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  const entries = Object.keys(files).length;
  end.writeUInt16LE(entries, 8);
  end.writeUInt16LE(entries, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBytes, end]);
}

function columnName(index) {
  let value = index + 1;
  let result = '';
  while (value) {
    value -= 1;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

function xmlEscape(value) {
  return String(value ?? '').replace(/[&<>"']/gu, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
  })[character]);
}

function buildXlsx(rows, { wrapColumns = [] } = {}) {
  const sheetRows = rows.map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.map((value, columnIndex) => {
    const reference = `${columnName(columnIndex)}${rowIndex + 1}`;
    const style = rowIndex === 0 ? ' s="2"' : wrapColumns.includes(columnIndex + 1) ? ' s="1"' : '';
    return `<c r="${reference}" t="inlineStr"${style}><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const maxColumn = columnName(Math.max(0, ...rows.map((row) => row.length - 1)));
  const maxRow = Math.max(1, rows.length);
  return zipFiles({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Undangan" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${maxColumn}${maxRow}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="5" width="20" customWidth="1"/><col min="6" max="6" width="72" customWidth="1"/><col min="7" max="7" width="48" customWidth="1"/></cols><sheetData>${sheetRows}</sheetData></worksheet>`
  });
}

function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22 || buffer.length > MAX_ARCHIVE_BYTES) throw new Error('File Excel tidak valid atau terlalu besar.');
  const minimum = Math.max(0, buffer.length - 65_557);
  let endOffset = -1;
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) { endOffset = offset; break; }
  }
  if (endOffset < 0 || buffer.readUInt16LE(endOffset + 4) !== 0 || buffer.readUInt16LE(endOffset + 6) !== 0) throw new Error('Arsip Excel tidak didukung.');
  const entriesCount = buffer.readUInt16LE(endOffset + 10);
  const directorySize = buffer.readUInt32LE(endOffset + 12);
  let offset = buffer.readUInt32LE(endOffset + 16);
  if (entriesCount > 100 || offset + directorySize > endOffset) throw new Error('Arsip Excel memiliki struktur tidak valid.');
  const entries = new Map();
  let expandedTotal = 0;
  for (let i = 0; i < entriesCount; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('Arsip Excel tidak valid.');
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const expandedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    if (flags & 1 || ![0, 8].includes(method) || name.includes('..') || name.startsWith('/') || nameLength > 300 || expandedSize > MAX_EXPANDED_BYTES) throw new Error('Arsip Excel memakai format yang tidak didukung.');
    expandedTotal += expandedSize;
    if (expandedTotal > MAX_EXPANDED_BYTES) throw new Error('Isi Excel terlalu besar setelah dibuka.');
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('Arsip Excel tidak valid.');
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataOffset, dataOffset + compressedSize);
    if (compressed.length !== compressedSize) throw new Error('Arsip Excel terpotong.');
    const content = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: MAX_EXPANDED_BYTES });
    if (content.length !== expandedSize || crc32(content) !== crc) throw new Error('Isi Excel rusak.');
    entries.set(name, content.toString('utf8'));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function rowsToGuestCsv(rows) {
  const nonEmpty = rows.filter((row) => row.some((value) => String(value || '').trim()));
  if (!nonEmpty.length) throw new Error('File Excel tidak berisi nama undangan.');
  const normalizeHeader = (value) => String(value || '').toLocaleLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/gu, '').replace(/[^a-z0-9]/gu, '');
  const first = nonEmpty[0].map(normalizeHeader);
  const idIndex = first.findIndex((value) => ['guestid', 'idtamu'].includes(value));
  const nameIndex = first.findIndex((value) => ['guestname', 'namapenerima', 'nama', 'name', 'namaperusahaan', 'namatamu', 'namatamuperusahaan', 'namaperusahaanataupenerima'].includes(value));
  const phoneIndex = first.findIndex((value) => ['guestphone', 'notelp', 'notelepon', 'nomortelepon', 'nomorhp', 'nohp', 'whatsapp', 'phonenumber', 'phone'].includes(value));
  const picIndex = first.findIndex((value) => ['pic', 'penanggungjawab', 'picdistribusi', 'distributionpic'].includes(value));
  const hasHeader = idIndex >= 0 || nameIndex >= 0 || phoneIndex >= 0 || picIndex >= 0;
  const data = nonEmpty.slice(hasHeader ? 1 : 0);
  if (!data.length || data.length > 150) throw new Error('Jumlah baris undangan harus antara 1 dan 150.');
  const hasIds = idIndex >= 0 && nameIndex >= 0;
  if (hasHeader && idIndex >= 0 && nameIndex < 0) throw new Error('Header Excel yang memakai ID harus memiliki Guest ID dan Nama Penerima.');
  if (hasHeader && nameIndex < 0) throw new Error('Kolom nama penerima tidak ditemukan. Gunakan header Nama Penerima atau Nama Tamu/Perusahaan.');
  const includePhone = phoneIndex >= 0;
  const includePic = picIndex >= 0;
  const header = [...(hasIds ? ['guestId'] : []), 'guestName', ...(includePic ? ['distributionPic'] : []), ...(includePhone ? ['guestPhone'] : [])];
  const csvRows = [header];
  for (const [index, row] of data.entries()) {
    const name = row[nameIndex >= 0 ? nameIndex : 0];
    if (name === undefined || !String(name).trim()) throw new Error(`Nama penerima pada baris ${index + 1} kosong.`);
    csvRows.push([...(hasIds ? [row[idIndex] || ''] : []), name, ...(includePic ? [row[picIndex] || ''] : []), ...(includePhone ? [row[phoneIndex] || ''] : [])]);
  }
  const csvCell = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return csvRows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

function parseSheetJsGuestCsv(buffer) {
  const workbook = SheetJS.read(buffer, {
    type: 'buffer', WTF: true, cellFormula: true, cellHTML: false, cellText: false,
    cellStyles: false, cellNF: false, bookVBA: false, bookFiles: false, sheetRows: 1001
  });
  const sheetName = workbook.SheetNames[0];
  const sheet = sheetName && workbook.Sheets[sheetName];
  if (!sheet) throw new Error('Workbook tidak memiliki lembar kerja.');
  const rangeRef = sheet['!fullref'] || sheet['!ref'];
  if (!rangeRef) throw new Error('Lembar kerja Excel kosong.');
  const range = SheetJS.utils.decode_range(rangeRef);
  if (range.e.r - range.s.r + 1 > 1000 || range.e.c - range.s.c + 1 > 50) throw new Error('Excel melebihi batas 1000 baris dan 50 kolom.');
  for (let row = range.s.r; row <= range.e.r; row += 1) {
    for (let column = range.s.c; column <= range.e.c; column += 1) {
      if (sheet[SheetJS.utils.encode_cell({ r: row, c: column })]?.f) throw new Error('Workbook tidak boleh memuat rumus pada data undangan.');
    }
  }
  return rowsToGuestCsv(SheetJS.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '', blankrows: false }));
}

function parseXlsxGuestCsv(buffer) {
  const entries = readZipEntries(buffer);
  if (!entries.has('xl/workbook.xml') || !entries.has('xl/_rels/workbook.xml.rels')) throw new Error('Workbook Excel tidak valid.');
  for (const [path, content] of entries) {
    if (/\.(?:xml|rels)$/iu.test(path) && /<!DOCTYPE|<!ENTITY/iu.test(content)) throw new Error('Workbook Excel tidak valid.');
  }
  for (const [relationshipPath, xml] of entries) {
    if (!/\.rels$/iu.test(relationshipPath)) continue;
    for (const relationship of xml.matchAll(/<(?:[\w.-]+:)?Relationship\b([^>]*)>/gu)) {
      const attributes = Object.fromEntries([...relationship[1].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)]
        .map((match) => [match[1], (match[2] ?? match[3]).replace(/&amp;/gu, '&').replace(/&quot;/gu, '"').replace(/&apos;/gu, "'").replace(/&lt;/gu, '<').replace(/&gt;/gu, '>')]));
      if (attributes.TargetMode?.toLowerCase() === 'external') continue;
      if (!attributes.Target || attributes.Target.includes('\\') || /^[a-z][a-z\d+.-]*:/iu.test(attributes.Target)) throw new Error('Lembar kerja Excel memiliki hubungan yang tidak valid.');
      let target;
      try { target = decodeURIComponent(attributes.Target.split(/[?#]/u, 1)[0]); }
      catch { throw new Error('Lembar kerja Excel memiliki hubungan yang tidak valid.'); }
      const relationshipParts = relationshipPath.match(/^(.*)\/_rels\/([^/]+)\.rels$/u);
      const sourceDirectory = relationshipPath === '_rels/.rels' ? '' : relationshipParts ? path.posix.dirname(`${relationshipParts[1]}/${relationshipParts[2]}`) : null;
      if (sourceDirectory === null) throw new Error('Workbook Excel memiliki hubungan yang tidak valid.');
      const resolved = path.posix.normalize(target.startsWith('/') ? target.slice(1) : path.posix.join(sourceDirectory, target));
      if (!resolved || resolved === '..' || resolved.startsWith('../') || path.posix.isAbsolute(resolved)) throw new Error('Lembar kerja Excel memiliki jalur yang tidak valid.');
    }
  }
  return parseSheetJsGuestCsv(buffer);
}

const EXCEL_EXTENSIONS = new Set(['.xls', '.xlsx', '.xlsm', '.xlsb', '.xlt', '.xltx', '.xltm']);

function parseExcelGuestCsv(buffer, extension) {
  const normalizedExtension = String(extension || '').toLowerCase();
  if (!EXCEL_EXTENSIONS.has(normalizedExtension)) throw new Error('Format Excel tidak didukung.');
  if (normalizedExtension === '.xlsx' || normalizedExtension === '.xlsm' || normalizedExtension === '.xltx' || normalizedExtension === '.xltm') {
    return parseXlsxGuestCsv(buffer);
  }
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || buffer.length > MAX_ARCHIVE_BYTES) throw new Error('File Excel tidak valid atau terlalu besar.');
  return parseSheetJsGuestCsv(buffer);
}

module.exports = { buildXlsx, crc32, parseExcelGuestCsv, parseXlsxGuestCsv, readZipEntries };
