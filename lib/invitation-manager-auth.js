'use strict';

const crypto = require('node:crypto');

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const DERIVED_KEY_LENGTH = 64;
const SESSION_IDLE_TTL_MS = 24 * 60 * 60 * 1000;
const SESSION_ABSOLUTE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = SESSION_IDLE_TTL_MS;
const COOKIE_NAME = '__Host-infinity8_manager';

function safeEqualText(left, right) {
  const leftHash = crypto.createHash('sha256').update(String(left)).digest();
  const rightHash = crypto.createHash('sha256').update(String(right)).digest();
  return crypto.timingSafeEqual(leftHash, rightHash) && String(left) === String(right);
}

function parsePasswordHash(encoded) {
  if (typeof encoded !== 'string') return null;
  const match = /^scrypt\$16384\$8\$1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{86})$/u.exec(encoded);
  if (!match) return null;
  const salt = Buffer.from(match[1], 'base64url');
  const expected = Buffer.from(match[2], 'base64url');
  if (salt.length !== 16 || expected.length !== DERIVED_KEY_LENGTH) return null;
  return { salt, expected };
}

function createRateLimiter({ limit, windowMs, now = Date.now, maxEntries = 10_000 }) {
  const entries = new Map();
  return {
    allow(key) {
      const timestamp = now();
      let entry = entries.get(key);
      if (!entry || timestamp - entry.startedAt >= windowMs) entry = { startedAt: timestamp, count: 0 };
      entry.count += 1;
      entries.set(key, entry);
      if (entries.size > maxEntries) {
        for (const [candidate, value] of entries) {
          if (timestamp - value.startedAt >= windowMs) entries.delete(candidate);
        }
        while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
      }
      return entry.count <= limit;
    },
    reset(key) { entries.delete(key); }
  };
}

function createManagerAuth({ username, passwordHash, sessionSecret, now = Date.now, sessionTtlMs, idleSessionTtlMs = sessionTtlMs ?? SESSION_IDLE_TTL_MS, absoluteSessionTtlMs = SESSION_ABSOLUTE_TTL_MS, loginRateLimit = {} }) {
  let parsedHash = parsePasswordHash(passwordHash);
  let encodedHash = passwordHash;
  let credentialVersion = 1;
  if (typeof username !== 'string' || !username || username.length > 128) throw new Error('Manager username configuration is invalid.');
  if (!parsedHash) throw new Error('Manager password hash configuration is invalid.');
  if (typeof sessionSecret !== 'string' || !/^[\da-fA-F]{64,}$/u.test(sessionSecret) || sessionSecret.length % 2 !== 0) {
    throw new Error('Manager session secret configuration is invalid.');
  }

  const key = Buffer.from(sessionSecret, 'hex');
  const sessions = new Map();
  const limiter = createRateLimiter({ limit: 5, windowMs: 15 * 60_000, now, ...loginRateLimit });

  function signature(id) {
    return crypto.createHmac('sha256', key).update(id).digest('base64url');
  }

  function parseCookie(cookieHeader = '') {
    const pair = cookieHeader.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE_NAME}=`));
    if (!pair) return null;
    const value = pair.slice(COOKIE_NAME.length + 1);
    const separator = value.lastIndexOf('.');
    if (separator <= 0) return null;
    const id = value.slice(0, separator);
    const supplied = value.slice(separator + 1);
    const expected = signature(id);
    if (!/^[A-Za-z0-9_-]{40,50}$/u.test(id) || !/^[A-Za-z0-9_-]{43}$/u.test(supplied)) return null;
    const suppliedBytes = Buffer.from(supplied, 'base64url');
    const expectedBytes = Buffer.from(expected, 'base64url');
    if (suppliedBytes.length !== expectedBytes.length || !crypto.timingSafeEqual(suppliedBytes, expectedBytes)) return null;
    const session = sessions.get(id);
    if (!session || session.expiresAt <= now() || session.absoluteExpiresAt <= now()) {
      sessions.delete(id);
      return null;
    }
    if (session.credentialVersion !== credentialVersion) {
      sessions.delete(id);
      return null;
    }
    return { id, ...session, cookieValue: `${id}.${supplied}` };
  }

  async function verifyCredentials(candidateUsername, candidatePassword) {
    const submittedPassword = typeof candidatePassword === 'string' ? candidatePassword : '';
    const derived = await new Promise((resolve, reject) => {
      crypto.scrypt(submittedPassword, parsedHash.salt, DERIVED_KEY_LENGTH, {
        N: SCRYPT_N,
        r: SCRYPT_R,
        p: SCRYPT_P,
        maxmem: 64 * 1024 * 1024
      }, (error, result) => error ? reject(error) : resolve(result));
    });
    const usernameMatches = safeEqualText(candidateUsername, username);
    const passwordMatches = crypto.timingSafeEqual(derived, parsedHash.expected);
    return usernameMatches && passwordMatches;
  }

  function createSession() {
    const id = crypto.randomBytes(32).toString('base64url');
    const csrfToken = crypto.randomBytes(32).toString('base64url');
    const createdAt = now();
    const absoluteExpiresAt = createdAt + absoluteSessionTtlMs;
    const expiresAt = Math.min(createdAt + idleSessionTtlMs, absoluteExpiresAt);
    sessions.set(id, { csrfToken, createdAt, lastActivityAt: createdAt, expiresAt, absoluteExpiresAt, credentialVersion });
    if (sessions.size > 10_000) {
      for (const [sessionId, value] of sessions) if (value.expiresAt <= now()) sessions.delete(sessionId);
      while (sessions.size > 10_000) sessions.delete(sessions.keys().next().value);
    }
    return { id, csrfToken, createdAt, expiresAt, absoluteExpiresAt, maxAgeSeconds: Math.max(0, Math.ceil((expiresAt - createdAt) / 1000)), cookieValue: `${id}.${signature(id)}` };
  }

  function touchSession(session) {
    if (!session) return null;
    const current = sessions.get(session.id);
    const timestamp = now();
    if (!current || current.expiresAt <= timestamp || current.absoluteExpiresAt <= timestamp
      || current.credentialVersion !== credentialVersion) {
      sessions.delete(session.id);
      return null;
    }
    current.lastActivityAt = timestamp;
    current.expiresAt = Math.min(timestamp + idleSessionTtlMs, current.absoluteExpiresAt);
    Object.assign(session, current, { id: session.id });
    return { ...session, cookieValue: session.cookieValue, maxAgeSeconds: Math.max(0, Math.ceil((session.expiresAt - timestamp) / 1000)) };
  }

  function verifyCsrf(session, token) {
    return Boolean(session && typeof token === 'string' && safeEqualText(token, session.csrfToken));
  }

  function deleteSession(session) {
    if (session) sessions.delete(session.id);
  }

  function updateCredentials(nextPasswordHash, nextCredentialVersion) {
    const nextParsedHash = parsePasswordHash(nextPasswordHash);
    const version = Number(nextCredentialVersion);
    if (!nextParsedHash || !Number.isSafeInteger(version) || version < 1) throw new Error('Manager credential state is invalid.');
    if (version !== credentialVersion || nextPasswordHash !== encodedHash) sessions.clear();
    parsedHash = nextParsedHash;
    encodedHash = nextPasswordHash;
    credentialVersion = version;
  }

  return { createSession, deleteSession, parseCookie, touchSession, updateCredentials, verifyCredentials, verifyCsrf };
}

function hashPassword(password, salt = crypto.randomBytes(16)) {
  if (typeof password !== 'string' || password.length < 16 || password.length > 256) throw new Error('Password length must be 16 to 256 characters.');
  if (!Buffer.isBuffer(salt) || salt.length !== 16) throw new Error('Password salt must be 16 random bytes.');
  const derived = crypto.scryptSync(password, salt, DERIVED_KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

function hashPasswordAsync(password, minimumLength = 16) {
  if (typeof password !== 'string' || password.length < minimumLength || password.length > 256) return Promise.reject(new Error(`Password length must be ${minimumLength} to 256 characters.`));
  const salt = crypto.randomBytes(16);
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, DERIVED_KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 64 * 1024 * 1024 }, (error, derived) => {
      if (error) reject(error);
      else resolve(`scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${derived.toString('base64url')}`);
    });
  });
}

module.exports = { COOKIE_NAME, SESSION_TTL_MS, SESSION_IDLE_TTL_MS, SESSION_ABSOLUTE_TTL_MS, createManagerAuth, createRateLimiter, hashPassword, hashPasswordAsync, parsePasswordHash };
