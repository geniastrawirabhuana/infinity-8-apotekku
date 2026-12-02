'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { issueInvitation } = require('../lib/invitations');

const ROOT = path.resolve(__dirname, '..');

function parseCsv(source) {
  const text = source.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  let closedQuote = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        value += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else value += char;
      continue;
    }
    if (char === '"') {
      if (value || closedQuote) throw new Error('CSV contains an invalid quote.');
      quoted = true;
    } else if (char === ',') {
      row.push(value);
      value = '';
      closedQuote = false;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      row.push(value);
      if (row.some((field) => field.trim())) rows.push(row);
      row = [];
      value = '';
      closedQuote = false;
    } else {
      if (closedQuote) throw new Error('CSV contains characters after a closing quote.');
      value += char;
    }
  }
  if (quoted) throw new Error('CSV contains an unterminated quoted field.');
  row.push(value);
  if (row.some((field) => field.trim())) rows.push(row);
  return rows;
}

function csvCell(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function invitationBaseUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('PUBLIC_BASE_URL must be a valid HTTPS website URL.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('PUBLIC_BASE_URL must be an HTTPS origin or path without credentials, query, or fragment.');
  }
  return parsed.toString().replace(/\/$/, '');
}

async function secureOutputDirectory(directory) {
  if (process.platform === 'win32') {
    let identity;
    try {
      identity = execFileSync('whoami', { encoding: 'utf8', windowsHide: true }).trim();
    } catch {
      throw new Error('Could not determine the current Windows operator account.');
    }
    if (!identity) throw new Error('Could not determine the current Windows operator account.');
    try {
      execFileSync('icacls', [directory, '/inheritance:r', '/grant:r', `${identity}:(OI)(CI)(F)`], { stdio: 'ignore' });
    } catch {
      throw new Error('Could not restrict output folder permissions; no invitation file was generated.');
    }
  } else {
    await fs.chmod(directory, 0o700);
  }
}

async function main() {
  const secret = process.env.INVITATION_TOKEN_SECRET || '';
  const baseUrl = invitationBaseUrl(process.env.PUBLIC_BASE_URL || '');
  const inputPath = path.join(ROOT, 'data', 'guests.csv');
  const outputPath = path.join(ROOT, 'output', 'invitations.csv');
  const rows = parseCsv(await fs.readFile(inputPath, 'utf8'));
  if (rows.length < 2 || rows[0].length !== 2 || rows[0][0].trim() !== 'guestId' || rows[0][1].trim() !== 'guestName') {
    throw new Error('CSV header must be exactly: guestId,guestName');
  }

  const seenIds = new Set();
  const seenTokens = new Set();
  const output = [['guestId', 'guestName', 'invitationUrl']];
  const now = Date.now();
  for (const row of rows.slice(1)) {
    if (row.length !== 2) throw new Error('Each guest row must contain exactly two columns.');
    const [guestId, guestName] = row.map((field) => field.trim());
    if (!guestId || seenIds.has(guestId)) throw new Error('Guest IDs must be non-empty and unique.');
    seenIds.add(guestId);
    const token = issueInvitation({ guestId, guestName }, secret, now);
    if (!token.startsWith('v2.')) throw new Error('Token generator returned an unsupported format.');
    if (seenTokens.has(token)) throw new Error('Token collision detected; generation stopped.');
    seenTokens.add(token);
    output.push([guestId, guestName, `${baseUrl}/#/undangan/${token}`]);
  }

  await fs.mkdir(path.dirname(outputPath), { recursive: true, mode: 0o700 });
  await secureOutputDirectory(path.dirname(outputPath));
  await fs.writeFile(outputPath, `${output.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  process.stdout.write(`Generated ${output.length - 1} invitation links at output/invitations.csv. Treat this file as confidential.\n`);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { csvCell, invitationBaseUrl, parseCsv };
