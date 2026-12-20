import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedHost, isAllowedOrigin } from '../server/hostcheck.js';

test('accepts loopback Host headers with the listening port', () => {
  for (const h of ['127.0.0.1:8765', 'localhost:8765', '[::1]:8765', 'LocalHost:8765']) {
    assert.equal(isAllowedHost(h, 8765), true, h);
  }
});

test('rejects foreign, port-less, wrong-port and malformed Host headers', () => {
  for (const h of [
    'evil.com',
    'evil.com:8765',
    'localhost',
    '127.0.0.1',
    '127.0.0.1:8766',
    'localhost:80',
    'localhost.:8765',
    '127.0.0.1.evil.com:8765',
    'localhost:8765.evil.com',
    ' localhost:8765',
    '::1:8765',
    '',
    undefined,
    null,
  ]) {
    assert.equal(isAllowedHost(h, 8765), false, String(h));
  }
});

test('accepts only exact loopback Origins with the listening port', () => {
  for (const o of ['http://127.0.0.1:8765', 'http://localhost:8765', 'http://[::1]:8765']) {
    assert.equal(isAllowedOrigin(o, 8765), true, o);
  }
  for (const o of [
    'http://evil.com',
    'http://127.0.0.1:8766',
    'http://127.0.0.1',
    'https://127.0.0.1:8765',
    'http://127.0.0.1:8765/',
    'http://localhost:8765.evil.com',
    'http://LOCALHOST:8765',
    'null',
    '',
    undefined,
    null,
  ]) {
    assert.equal(isAllowedOrigin(o, 8765), false, String(o));
  }
});

test('isAllowedFetch: Sec-Fetch-Site and Origin rules', async () => {
  const { isAllowedFetch } = await import('../server/hostcheck.js');
  assert.equal(isAllowedFetch({}, 8765), true);
  assert.equal(isAllowedFetch({ 'sec-fetch-site': 'same-origin' }, 8765), true);
  assert.equal(isAllowedFetch({ 'sec-fetch-site': 'none' }, 8765), true);
  assert.equal(isAllowedFetch({ 'sec-fetch-site': 'cross-site' }, 8765), false);
  assert.equal(isAllowedFetch({ 'sec-fetch-site': 'same-site' }, 8765), false);
  assert.equal(isAllowedFetch({ origin: 'http://127.0.0.1:8765' }, 8765), true);
  assert.equal(isAllowedFetch({ origin: 'http://evil.com' }, 8765), false);
  assert.equal(isAllowedFetch({ origin: 'null' }, 8765), false);
});
