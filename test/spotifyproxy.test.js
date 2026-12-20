import test from 'node:test';
import assert from 'node:assert/strict';
import { upstreamPath, parseRetryAfter, nextBlockedUntil, retryAfterSeconds } from '../server/spotifyproxy.js';

test('maps /sp/v1/<path>?<query> to the upstream /v1 path', () => {
  assert.equal(upstreamPath('/sp/v1/me/player?additional_types=episode'), '/v1/me/player?additional_types=episode');
  assert.equal(upstreamPath('/sp/v1/me/player/recently-played?limit=40'), '/v1/me/player/recently-played?limit=40');
  assert.equal(upstreamPath('/sp/v1/playlists/37i9dQZF1DX0XUsuxWHRQd/items'), '/v1/playlists/37i9dQZF1DX0XUsuxWHRQd/items');
  assert.equal(
    upstreamPath('/sp/v1/me/player/queue?uri=spotify%3Atrack%3A4iV5W9uYEdYUVa79Axb7Rh'),
    '/v1/me/player/queue?uri=spotify%3Atrack%3A4iV5W9uYEdYUVa79Axb7Rh',
  );
  assert.equal(upstreamPath('/sp/v1/search?q=%EC%9E%AC%EC%A6%88&type=track%2Calbum&limit=10'), '/v1/search?q=%EC%9E%AC%EC%A6%88&type=track%2Calbum&limit=10');
});

test('rejects paths that could leave the API or the host', () => {
  for (const u of [
    '/sp/v1/',
    '/sp/v1',
    '/sp/v2/me',
    '/api/window',
    '/sp/v1/../v1/me',
    '/sp/v1/me/../../x',
    '/sp/v1/%2e%2e/me',
    '/sp/v1/me%2fplayer',
    '/sp/v1//evil.com/x',
    '/sp/v1/me//player',
    '/sp/v1/me/player/',
    '/sp/v1/me\\player',
    '/sp/v1/@evil.com',
    '/sp/v1/https:/evil.com',
    '/sp/v1/me.player',
    '/sp/v1/me?x=1#frag',
    '/sp/v1/me?x=a b',
    '/sp/v1/me?x=a\\b',
    '/sp/v1/' + 'a'.repeat(5000),
    '',
    undefined,
    null,
  ]) {
    assert.equal(upstreamPath(u), null, String(u));
  }
});

test('the mapped path always stays on the fixed upstream origin', () => {
  const base = new URL('https://api.spotify.com');
  for (const u of ['/sp/v1/me?next=//evil.com', '/sp/v1/me?u=http://evil.com/', '/sp/v1/x?@evil.com']) {
    const url = new URL(upstreamPath(u), base);
    assert.equal(url.origin, 'https://api.spotify.com', u);
    assert.ok(url.pathname.startsWith('/v1/'), u);
  }
});

test('parses Retry-After seconds and HTTP dates', () => {
  const now = Date.parse('2026-12-19T10:00:00Z');
  assert.equal(parseRetryAfter('18302', now), 18302);
  assert.equal(parseRetryAfter('0', now), 1);
  assert.equal(parseRetryAfter('2.5', now), 3);
  assert.equal(parseRetryAfter('Sat, 19 Dec 2026 10:02:00 GMT', now), 120);
  assert.equal(parseRetryAfter('', now), null);
  assert.equal(parseRetryAfter(null, now), null);
  assert.equal(parseRetryAfter('soon', now), null);
  assert.equal(parseRetryAfter('-5', now), null);
});

test('a 429 blocks for exactly Retry-After; other statuses and shorter blocks do not change it', () => {
  const now = 1_000_000;
  const b = nextBlockedUntil(0, 429, '18302', now);
  assert.equal(b, now + 18302 * 1000);
  assert.equal(nextBlockedUntil(b, 200, null, now + 5), b);
  assert.equal(nextBlockedUntil(b, 429, '120', now + 5), b, 'a block never shrinks');
  assert.equal(nextBlockedUntil(0, 429, null, now), now + 30 * 1000, 'missing header: 30 s');
  assert.equal(nextBlockedUntil(0, 429, '999999', now), now + 24 * 3600 * 1000, 'capped at 24 h');
  assert.equal(nextBlockedUntil(0, 500, '120', now), 0);
  assert.equal(retryAfterSeconds(now + 120000, now), 120);
  assert.equal(retryAfterSeconds(now + 1, now), 1);
  assert.equal(retryAfterSeconds(now - 10, now), 1);
});
