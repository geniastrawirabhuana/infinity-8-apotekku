'use strict';

const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');

const TOKEN_VERSION = 'v1';
const PAYLOAD_VERSION = 1;
const EVENT_EXPIRY_MS = Date.parse('2026-12-31T00:00:00+08:00');
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_GUEST_NAME_LENGTH = 80;
const AAD = Buffer.from('infinity8-invitation:v1', 'utf8');

function parseSecret(secret) {
  if (typeof secret !== 'string' || !/^[\da-fA-F]{64}$/.test(secret)) return null;
  return Buffer.from(secret, 'hex');
}

function sealPayload(payload, secret) {
  const key = parseSecret(secret);
  if (!key) throw new Error('Invitation token service is not configured.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(AAD);
  const plaintext = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${TOKEN_VERSION}.${iv.toString('base64url')}.${ciphertext.toString('base64url')}.${tag.toString('base64url')}`;
}

function issueInvitation({ guestId, guestName }, secret, now = Date.now()) {
  const cleanId = typeof guestId === 'string' ? guestId.trim() : '';
  const cleanName = typeof guestName === 'string' ? guestName.trim().normalize('NFC') : '';
  if (!cleanId || cleanId.length > 128) throw new Error('Guest ID is invalid.');
  if (!cleanName || Array.from(cleanName).length > MAX_GUEST_NAME_LENGTH || /[\u0000-\u001f\u007f]/u.test(cleanName)) {
    throw new Error('Guest name is invalid.');
  }
  if (!Number.isSafeInteger(now) || now >= EVENT_EXPIRY_MS) throw new Error('Invitations cannot be issued after the event expiry.');
  return sealPayload({
    version: PAYLOAD_VERSION,
    guestId: cleanId,
    guestName: cleanName,
    issuedAt: now,
    expiresAt: EVENT_EXPIRY_MS
  }, secret);
}

function decryptPayload(token, secret) {
  const key = parseSecret(secret);
  if (!key || typeof token !== 'string' || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== TOKEN_VERSION) return null;
  const [, encodedIv, encodedCiphertext, encodedTag] = parts;
  if (!/^[A-Za-z\d_-]{16}$/.test(encodedIv) || !/^[A-Za-z\d_-]*$/.test(encodedCiphertext) || !/^[A-Za-z\d_-]{22}$/.test(encodedTag)) return null;
  try {
    const iv = Buffer.from(encodedIv, 'base64url');
    const ciphertext = Buffer.from(encodedCiphertext, 'base64url');
    const tag = Buffer.from(encodedTag, 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) return null;
    if (iv.toString('base64url') !== encodedIv || ciphertext.toString('base64url') !== encodedCiphertext || tag.toString('base64url') !== encodedTag) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    return null;
  }
}

function validateInvitationToken(token, secret, now = Date.now()) {
  const invalid = { valid: false, guest: null };
  const plaintext = decryptPayload(token, secret);
  if (!plaintext) return invalid;
  let payload;
  try {
    payload = JSON.parse(plaintext.toString('utf8'));
  } catch {
    return invalid;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.version !== PAYLOAD_VERSION) return invalid;
  if (typeof payload.guestId !== 'string' || !payload.guestId.trim() || payload.guestId.length > 128) return invalid;
  if (typeof payload.guestName !== 'string') return invalid;
  const guestName = payload.guestName.trim().normalize('NFC');
  if (!guestName || Array.from(guestName).length > MAX_GUEST_NAME_LENGTH || /[\u0000-\u001f\u007f]/u.test(guestName)) return invalid;
  if (!Number.isSafeInteger(payload.issuedAt) || !Number.isSafeInteger(payload.expiresAt)) return invalid;
  if (payload.issuedAt > now + CLOCK_SKEW_MS || payload.issuedAt >= payload.expiresAt) return invalid;
  if (payload.expiresAt !== EVENT_EXPIRY_MS || now >= payload.expiresAt) return invalid;
  return { valid: true, guest: { name: guestName } };
}

module.exports = {
  CLOCK_SKEW_MS,
  EVENT_EXPIRY_MS,
  MAX_GUEST_NAME_LENGTH,
  issueInvitation,
  sealPayload,
  validateInvitationToken
};
