'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { clientAddress, isPrivatePeer } = require('../lib/client-address');

test('Railway client IP is used only for an explicitly trusted private proxy peer', () => {
  const previous = { NODE_ENV: process.env.NODE_ENV, TRUST_RAILWAY_PROXY: process.env.TRUST_RAILWAY_PROXY };
  try {
    const request = { socket: { remoteAddress: 'fd12:abcd::1' }, headers: { 'x-real-ip': '203.0.113.21' } };
    process.env.NODE_ENV = 'production';
    delete process.env.TRUST_RAILWAY_PROXY;
    assert.equal(clientAddress(request), 'fd12:abcd::1');
    process.env.TRUST_RAILWAY_PROXY = '1';
    assert.equal(clientAddress(request), '203.0.113.21');
    request.socket.remoteAddress = '198.51.100.7';
    assert.equal(clientAddress(request), '198.51.100.7');
    request.socket.remoteAddress = 'fd12:abcd::1';
    request.headers['x-real-ip'] = '203.0.113.21, 198.51.100.7';
    assert.equal(clientAddress(request), 'fd12:abcd::1');
    process.env.NODE_ENV = 'development';
    request.headers['x-real-ip'] = '203.0.113.21';
    assert.equal(clientAddress(request), 'fd12:abcd::1');
    assert.equal(isPrivatePeer('10.0.0.1'), true);
    assert.equal(isPrivatePeer('8.8.8.8'), false);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
