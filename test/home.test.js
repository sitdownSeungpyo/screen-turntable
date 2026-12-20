import test from 'node:test';
import assert from 'node:assert/strict';
import { recentRow, topTracksRow, albumsRow, playlistsRow, HomeFeed, HOME_ROWS, TOP_SCOPE } from '../public/js/home.js';
import { ApiError } from '../public/js/spotify.js';
import { POLL } from '../public/js/lib/schedule.js';

const album = (id, name = `앨범 ${id}`) => ({
  id, uri: `spotify:album:${id}`, name, release_date: '2001-02-03', images: [{ url: `https://i/${id}`, width: 300 }],
  artists: [{ name: '가수' }],
});
const track = (id, alb = 'a1', extra = {}) => ({
  type: 'track', id, uri: `spotify:track:${id}`, name: `곡 ${id}`, duration_ms: 1000,
  artists: [{ id: 'ar1', uri: 'spotify:artist:ar1', name: '가수' }], album: album(alb), ...extra,
});
const play = (t, ctx) => ({ track: t, played_at: '2026-12-01T00:00:00Z', context: ctx ? { type: ctx.split(':')[1], uri: ctx } : null });

test('recentRow: one sleeve per context, newest first, track when the context is unknown', () => {
  const pl = { kind: 'playlist', uri: 'spotify:playlist:p1', name: '내 리스트', id: 'p1', own: true, total: 3 };
  const json = {
    items: [
      play(track('t1'), 'spotify:playlist:p1'),
      play(track('t2'), 'spotify:playlist:p1'), // same playlist -> deduped
      play(track('t3', 'a2'), 'spotify:album:a2'),
      play(track('t4', 'a2'), 'spotify:album:a2'), // same album -> deduped
      play(track('t5'), 'spotify:artist:ar1'),
      play(track('t6'), 'spotify:playlist:editorial'), // not in the user's playlists -> the track
      play(track('t7'), null),
      play(track('t7'), null), // same track again
      play(track('t8'), 'spotify:user:me:collection'), // liked songs -> the track
      play(track('t9', 'a1', { is_local: true }), null), // local file dropped
      play(track('t10', 'a3'), 'spotify:album:other'), // album context of another album -> the track
      null,
    ],
  };
  const row = recentRow(json, new Map([[pl.uri, pl]]));
  assert.deepEqual(row.map((s) => [s.kind, s.uri]), [
    ['playlist', 'spotify:playlist:p1'],
    ['album', 'spotify:album:a2'],
    ['artist', 'spotify:artist:ar1'],
    ['track', 'spotify:track:t6'],
    ['track', 'spotify:track:t7'],
    ['track', 'spotify:track:t8'],
    ['track', 'spotify:track:t10'],
  ]);
  assert.equal(row[0], pl);
  assert.equal(row[1].name, '앨범 a2');
  assert.equal(row[2].name, '가수');
  // a track sleeve keeps its album URI, so it can play in the album context
  assert.equal(row[3].track.albumUri, 'spotify:album:a1');
});

test('recentRow: limit, empty and odd input', () => {
  const items = Array.from({ length: 30 }, (_, i) => play(track(`x${i}`), null));
  assert.equal(recentRow({ items }, new Map(), 20).length, 20);
  assert.deepEqual(recentRow(null), []);
  assert.deepEqual(recentRow({ items: [{}, { track: null }, { item: track('ep') }] }).map((s) => s.uri), ['spotify:track:ep']);
});

test('topTracksRow / albumsRow / playlistsRow shape and dedupe', () => {
  const top = topTracksRow({ items: [track('a'), track('b'), track('a'), track('c', 'a1', { is_local: true }), null] });
  assert.deepEqual(top.map((s) => s.uri), ['spotify:track:a', 'spotify:track:b']);
  assert.equal(top[0].kind, 'track');

  const albums = albumsRow({ items: [{ album: album('a1') }, { album: null }, null, { album: album('a2') }] });
  assert.deepEqual(albums.map((s) => [s.kind, s.uri, s.sub]), [
    ['album', 'spotify:album:a1', '가수 · 2001'],
    ['album', 'spotify:album:a2', '가수 · 2001'],
  ]);

  const raw = { items: [{ id: 'p1', uri: 'spotify:playlist:p1', name: 'P', owner: { id: 'me' }, items: { total: 4 } }, null, { id: 'p2' }] };
  assert.deepEqual(playlistsRow(raw, 'me').map((p) => [p.uri, p.own, p.total]), [['spotify:playlist:p1', true, 4]]);
  assert.equal(playlistsRow(raw, 'someone').at(0).own, false);
  assert.equal(playlistsRow(raw, null).at(0).own, null, 'unknown owner without GET /me');
});

/** Fake player: counts requests per path. */
function fakePlayer({ scopes = true, fail = {}, blockedMs = 0 } = {}) {
  const calls = [];
  const api = async (method, path) => {
    calls.push(path);
    await null;
    if (fail[path]) throw fail[path];
    if (path === '/me/player/recently-played') return { items: [play(track('t1'), 'spotify:playlist:p1'), play(track('t2'), null)] };
    if (path === '/me/top/tracks') return { items: [track('t3')] };
    if (path === '/me/playlists') return { items: [{ id: 'p1', uri: 'spotify:playlist:p1', name: 'P', owner: { id: 'me' } }] };
    if (path === '/me/albums') return { items: [{ album: album('a1') }] };
    throw new Error(`unexpected ${path}`);
  };
  return {
    calls,
    api,
    blockedMs,
    _me: { id: 'me' },
    hasScope: (s) => (s === TOP_SCOPE ? scopes : true),
  };
}

test('HomeFeed: ≤ 4 requests per open, all cached for 10 min', async () => {
  let now = 1_000_000;
  const p = fakePlayer();
  const h = new HomeFeed(p, { now: () => now });
  assert.equal(h.isFresh(), false);
  const rows = await h.load();
  assert.equal(p.calls.length, 4);
  assert.equal(new Set(p.calls).size, 4);
  assert.deepEqual(rows.map((r) => r.key), HOME_ROWS.map(([k]) => k));
  assert.ok(rows.every((r) => r.state === 'ok' && r.items.length));
  // the recent row names its playlist context from the playlists row
  assert.equal(rows[0].items[0].kind, 'playlist');
  assert.equal(rows[0].items[0].name, 'P');

  now += POLL.HOME_CACHE_MS - 1;
  assert.equal(h.isFresh(), true);
  await h.load();
  assert.equal(p.calls.length, 4, 'second open inside 10 min sends nothing');

  now += 2;
  await h.load();
  assert.equal(p.calls.length, 8, 'after 10 min one request per row again');
});

test('HomeFeed: concurrent loads share one round of requests', async () => {
  const p = fakePlayer();
  const h = new HomeFeed(p);
  await Promise.all([h.load(), h.load(), h.load()]);
  assert.equal(p.calls.length, 4);
});

test('HomeFeed: token without user-top-read -> no top request, re-login row', async () => {
  const p = fakePlayer({ scopes: false });
  const h = new HomeFeed(p);
  const rows = await h.load();
  assert.equal(p.calls.includes('/me/top/tracks'), false);
  assert.equal(p.calls.length, 3);
  assert.equal(rows.find((r) => r.key === 'top').state, 'scope');
  assert.equal(h.isFresh(), true);
});

test('HomeFeed: 403 scope answer is cached as the re-login row', async () => {
  let now = 0;
  const p = fakePlayer({ fail: { '/me/top/tracks': new ApiError(403, '', 'Insufficient client scope') } });
  const h = new HomeFeed(p, { now: () => now });
  const rows = await h.load();
  assert.equal(rows.find((r) => r.key === 'top').state, 'scope');
  now += 1000;
  await h.load();
  assert.equal(p.calls.length, 4, 'not asked again inside the cache time');
});

test('HomeFeed: a failed row is retried alone; older data of it stays', async () => {
  const p = fakePlayer({ fail: { '/me/albums': new ApiError(500, '', 'boom') } });
  const h = new HomeFeed(p);
  let rows = await h.load();
  assert.equal(rows.find((r) => r.key === 'albums').state, 'error');
  assert.equal(h.isFresh(), false);
  p.calls.length = 0;
  await h.load();
  assert.deepEqual(p.calls, ['/me/albums'], 'only the failed row');
  rows = h.rows();
  assert.equal(rows.find((r) => r.key === 'albums').state, 'error');
});

test('HomeFeed: nothing is sent while rate-limited; cached rows still shown', async () => {
  const p = fakePlayer();
  const h = new HomeFeed(p);
  await h.load();
  p.calls.length = 0;
  p.blockedMs = 120000;
  h.cache.forEach((c) => (c.at = -Infinity)); // all stale
  const rows = await h.load();
  assert.equal(p.calls.length, 0);
  assert.equal(rows.length, 4);
  assert.match(h.blocked, /약 2분/);
  p.blockedMs = 0;
  await h.load();
  assert.equal(p.calls.length, 4);
  assert.equal(h.blocked, '');
});

test('HomeFeed: 429 on a row keeps the old items and reports the block', async () => {
  const p = fakePlayer();
  const h = new HomeFeed(p);
  await h.load();
  h.cache.forEach((c) => (c.at = -Infinity));
  p.calls.length = 0;
  const e429 = new ApiError(429, 'RATE_LIMITED', 'limit', 60000);
  p.api = async (m, path) => {
    p.calls.push(path);
    throw e429;
  };
  const rows = await h.load();
  assert.ok(rows.every((r) => r.state === 'ok' && r.items.length), 'old data kept');
  assert.match(h.blocked, /약 1분/);
});
