'use strict';

const { randomBytes } = require('node:crypto');

function recipientSlug(name) {
  const slug = String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 48).replace(/-$/u, '');
  return slug || 'undangan';
}

function createShortCode(name, includeName = true) {
  const entropy = randomBytes(12).toString('base64url');
  return `${includeName ? `${recipientSlug(name)}-` : ''}${entropy}`;
}

module.exports = { createShortCode, recipientSlug };
