'use strict';

const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const { TextDecoder } = require('node:util');

const TOKEN_VERSION_V1 = 'v1';
const TOKEN_VERSION_V2 = 'v2';
const PAYLOAD_VERSION_V1 = 1;
const PAYLOAD_VERSION_V2 = 2;
const EVENT_EXPIRY_MS = Date.parse('2026-12-31T00:00:00+08:00');
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_GUEST_NAME_LENGTH = 80;
const MAX_TIMESTAMP = 0xffffffffffff;
const AAD_V1 = Buffer.from('infinity8-invitation:v1', 'utf8');
const AAD_V2 = Buffer.from('infinity8-invitation:v2', 'utf8');
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function parseSecret(secret) {
  if (typeof secret !== 'string' || !/^[\da-fA-F]{64}$/.test(secret)) return null;
  return Buffer.from(secret, 'hex');
}

function encrypt(plaintext, secret, aad, version) {
  const key = parseSecret(secret);
  if (!key) throw new Error('Invitation token service is not configured.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  if (version === TOKEN_VERSION_V1) {
    return `${version}.${iv.toString('base64url')}.${ciphertext.toString('base64url')}.${tag.toString('base64url')}`;
  }
  return `${version}.${Buffer.concat([iv, ciphertext, tag]).toString('base64url')}`;
}

// Kept for validating and generating V1 compatibility fixtures.
function sealPayload(payload, secret) {
  const plaintext = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload), 'utf8');
  return encrypt(plaintext, secret, AAD_V1, TOKEN_VERSION_V1);
}

// Compact V2 token: v2.<base64url(12-byte IV || ciphertext || 16-byte GCM tag)>.
function sealCompactPayload(payload, secret) {
  const plaintext = Buffer.isBuffer(payload) ? payload : serializeV2Payload(payload);
  return encrypt(plaintext, secret, AAD_V2, TOKEN_VERSION_V2);
}

function validateGuest({ guestId, guestName }, now, expiresAt) {
  const cleanId = typeof guestId === 'string' ? guestId.trim() : '';
  const cleanName = typeof guestName === 'string' ? guestName.trim().normalize('NFC') : '';
  if (!cleanId || cleanId.length > 128 || /[\u0000-\u001f\u007f]/u.test(cleanId)) throw new Error('Guest ID is invalid.');
  if (!cleanName || Array.from(cleanName).length > MAX_GUEST_NAME_LENGTH || /[\u0000-\u001f\u007f]/u.test(cleanName)) {
    throw new Error('Guest name is invalid.');
  }
  if (!Number.isSafeInteger(now) || now < 0 || now > MAX_TIMESTAMP
    || !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > MAX_TIMESTAMP) throw new Error('Invitation expiry is invalid.');
  return { cleanId, cleanName };
}

function issueInvitation({ guestId, guestName }, secret, now = Date.now(), expiresAt = EVENT_EXPIRY_MS) {
  const { cleanId, cleanName } = validateGuest({ guestId, guestName }, now, expiresAt);
  return sealCompactPayload({
    version: PAYLOAD_VERSION_V2,
    guestId: cleanId,
    guestName: cleanName,
    issuedAt: now,
    expiresAt
  }, secret);
}

function issueInvitationV1({ guestId, guestName }, secret, now = Date.now()) {
  const { cleanId, cleanName } = validateGuest({ guestId, guestName }, now, EVENT_EXPIRY_MS);
  return sealPayload({
    version: PAYLOAD_VERSION_V1,
    guestId: cleanId,
    guestName: cleanName,
    issuedAt: now,
    expiresAt: EVENT_EXPIRY_MS
  }, secret);
}

function serializeV2Payload(payload) {
  if (!payload || typeof payload !== 'object' || payload.version !== PAYLOAD_VERSION_V2) throw new Error('Invitation payload is invalid.');
  if (typeof payload.guestId !== 'string' || typeof payload.guestName !== 'string') throw new Error('Invitation payload is invalid.');
  if (!Number.isSafeInteger(payload.issuedAt) || !Number.isSafeInteger(payload.expiresAt) || payload.issuedAt < 0 || payload.expiresAt < 0 || payload.issuedAt > MAX_TIMESTAMP || payload.expiresAt > MAX_TIMESTAMP) {
    throw new Error('Invitation payload is invalid.');
  }
  const guestId = Buffer.from(payload.guestId, 'utf8');
  const guestName = Buffer.from(payload.guestName, 'utf8');
  if (!guestId.length || guestId.length > 0xffff || !guestName.length || guestName.length > 0xffff) throw new Error('Invitation payload is invalid.');
  const plaintext = Buffer.alloc(18 + guestId.length + guestName.length);
  plaintext.writeUInt8(PAYLOAD_VERSION_V2, 0);
  plaintext.writeUInt16BE(guestId.length, 1);
  plaintext.writeUInt16BE(guestName.length, 3);
  plaintext.writeUIntBE(payload.issuedAt, 6, 6);
  plaintext.writeUIntBE(payload.expiresAt, 12, 6);
  guestId.copy(plaintext, 18);
  guestName.copy(plaintext, 18 + guestId.length);
  return plaintext;
}

function deserializeV2Payload(plaintext) {
  if (plaintext.length < 18 || plaintext.readUInt8(0) !== PAYLOAD_VERSION_V2) return null;
  const guestIdLength = plaintext.readUInt16BE(1);
  const guestNameLength = plaintext.readUInt16BE(3);
  if (!guestIdLength || !guestNameLength || plaintext.length !== 18 + guestIdLength + guestNameLength) return null;
  try {
    return {
      version: PAYLOAD_VERSION_V2,
      guestId: utf8Decoder.decode(plaintext.subarray(18, 18 + guestIdLength)),
      guestName: utf8Decoder.decode(plaintext.subarray(18 + guestIdLength)),
      issuedAt: plaintext.readUIntBE(6, 6),
      expiresAt: plaintext.readUIntBE(12, 6)
    };
  } catch {
    return null;
  }
}

function decryptV1Payload(token, key) {
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== TOKEN_VERSION_V1) return null;
  const [, encodedIv, encodedCiphertext, encodedTag] = parts;
  if (!/^[A-Za-z\d_-]{16}$/.test(encodedIv) || !/^[A-Za-z\d_-]+$/.test(encodedCiphertext) || !/^[A-Za-z\d_-]{22}$/.test(encodedTag)) return null;
  try {
    const iv = Buffer.from(encodedIv, 'base64url');
    const ciphertext = Buffer.from(encodedCiphertext, 'base64url');
    const tag = Buffer.from(encodedTag, 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) return null;
    if (iv.toString('base64url') !== encodedIv || ciphertext.toString('base64url') !== encodedCiphertext || tag.toString('base64url') !== encodedTag) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    decipher.setAAD(AAD_V1);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    return null;
  }
}

function decryptV2Payload(token, key) {
  const parts = token.split('.');
  if (parts.length !== 2 || parts[0] !== TOKEN_VERSION_V2 || !/^[A-Za-z\d_-]+$/.test(parts[1])) return null;
  try {
    const packed = Buffer.from(parts[1], 'base64url');
    if (packed.toString('base64url') !== parts[1] || packed.length < 46) return null;
    const iv = packed.subarray(0, 12);
    const ciphertext = packed.subarray(12, -16);
    const tag = packed.subarray(-16);
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    decipher.setAAD(AAD_V2);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return deserializeV2Payload(plaintext);
  } catch {
    return null;
  }
}

function validateInvitationClaims(token, secret, now = Date.now()) {
  const invalid = { valid: false, guest: null };
  if (typeof token !== 'string' || token.length > 4096) return invalid;
  const key = parseSecret(secret);
  if (!key) return invalid;
  let payload;
  if (token.startsWith(`${TOKEN_VERSION_V1}.`)) {
    let plaintext;
    try { plaintext = decryptV1Payload(token, key); } catch { return invalid; }
    if (!plaintext) return invalid;
    try { payload = JSON.parse(plaintext.toString('utf8')); } catch { return invalid; }
  } else if (token.startsWith(`${TOKEN_VERSION_V2}.`)) {
    payload = decryptV2Payload(token, key);
    if (!payload) return invalid;
  } else return invalid;

  const expectedVersion = token.startsWith(`${TOKEN_VERSION_V1}.`) ? PAYLOAD_VERSION_V1 : PAYLOAD_VERSION_V2;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.version !== expectedVersion) return invalid;
  if (expectedVersion === PAYLOAD_VERSION_V1 && payload.expiresAt !== EVENT_EXPIRY_MS) return invalid;
  if (typeof payload.guestId !== 'string' || !payload.guestId.trim() || payload.guestId.length > 128 || /[\u0000-\u001f\u007f]/u.test(payload.guestId)) return invalid;
  if (typeof payload.guestName !== 'string') return invalid;
  const guestName = payload.guestName.trim().normalize('NFC');
  if (!guestName || Array.from(guestName).length > MAX_GUEST_NAME_LENGTH || /[\u0000-\u001f\u007f]/u.test(guestName)) return invalid;
  if (!Number.isSafeInteger(payload.issuedAt) || !Number.isSafeInteger(payload.expiresAt)
    || payload.issuedAt < 0 || payload.expiresAt < 0 || payload.issuedAt > MAX_TIMESTAMP || payload.expiresAt > MAX_TIMESTAMP) return invalid;
  if (payload.issuedAt > now + CLOCK_SKEW_MS || payload.issuedAt >= payload.expiresAt) return invalid;
  if (now >= payload.expiresAt) return { ...invalid, expired: true };
  return { valid: true, guest: { id: payload.guestId.trim(), name: guestName }, issuedAt: payload.issuedAt };
}

function validateInvitationToken(token, secret, now = Date.now()) {
  const result = validateInvitationClaims(token, secret, now);
  return result.valid ? { valid: true, guest: { name: result.guest.name } } : result;
}

module.exports = {
  CLOCK_SKEW_MS,
  EVENT_EXPIRY_MS,
  MAX_GUEST_NAME_LENGTH,
  issueInvitation,
  issueInvitationV1,
  sealCompactPayload,
  sealPayload,
  validateInvitationClaims,
  validateInvitationToken
};
