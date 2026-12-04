'use strict';

const net = require('node:net');

function isPrivatePeer(address) {
  const value = String(address || '').toLowerCase();
  if (net.isIP(value) === 6) return /^(?:fc|fd)[0-9a-f]{2}:/u.test(value);
  if (net.isIP(value) !== 4) return false;
  const parts = value.split('.').map(Number);
  return parts[0] === 10 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168);
}

function clientAddress(request) {
  const peer = request.socket.remoteAddress || 'unknown';
  if (process.env.NODE_ENV !== 'production' || process.env.TRUST_RAILWAY_PROXY !== '1' || !isPrivatePeer(peer)) return peer;
  const header = request.headers['x-real-ip'];
  return typeof header === 'string' && net.isIP(header) ? header : peer;
}

module.exports = { clientAddress, isPrivatePeer };
