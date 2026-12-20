import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { sanitizeMprisEvent, startMprisServer, defaultMprisSock, absentEvent, MAX_LINE } from '../server/mpris.js';
import { decideMpris, mprisTrack, isUsable, MPRIS } from '../public/js/lib/mpris.js';
import { normalizeSearch, normalizeItem } from '../public/js/lib/normalize.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE = path.join(ROOT, 'server', 'mpris-bridge.py');
const ID = '08xMOoUaMWWlNStVUdBTBC';
const ID2 = '4iV5W9uYEdYUVa79Axb7Rh';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The real Spotify desktop app's Metadata (gdbus, read-only), as plain JSON.
const SPOTIFY_MD = {
  'mpris:trackid': `/com/spotify/track/${ID}`,
  'mpris:length': 196333000,
  'mpris:artUrl': 'https://i.scdn.co/image/ab67616d0000b27304c43d2427758c85af5b65ad',
  'xesam:album': 'Because',
  'xesam:albumArtist': ['ASH ISLAND'],
  'xesam:artist': ['ASH ISLAND'],
  'xesam:title': 'Because',
  'xesam:url': `https://open.spotify.com/track/${ID}`,
};

function parse(status, metadata) {
  const r = spawnSync('python3', ['-I', BRIDGE, '--parse'], { input: JSON.stringify({ status, metadata }), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

function tmpSock() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lpv-mpris-'));
  return { dir, sock: path.join(dir, 'run', 'mpris.sock') };
}

// ---------------------------------------------------------------- bridge parsing (python, fixtures)

test('bridge: Spotify track metadata -> event', () => {
  assert.deepEqual(parse('Playing', SPOTIFY_MD), {
    status: 'Playing',
    trackUri: `spotify:track:${ID}`,
    kind: 'track',
    title: 'Because',
    artists: ['ASH ISLAND'],
    album: 'Because',
    artUrl: 'https://i.scdn.co/image/ab67616d0000b27304c43d2427758c85af5b65ad',
    lengthMs: 196333,
  });
});

test('bridge: episodes, ads, local files and junk have no trackUri', () => {
  const ep = parse('Playing', { 'mpris:trackid': '/com/spotify/episode/5Xt5DXGzch68nYYamXrNxZ', 'xesam:title': 'Ep' });
  assert.equal(ep.trackUri, null);
  assert.equal(ep.kind, 'episode');
  assert.equal(parse('Playing', { 'mpris:trackid': '/com/spotify/ad/123' }).kind, 'ad');
  assert.equal(parse('Paused', { 'mpris:trackid': 'spotify:local:a:b:c:200' }).kind, 'local');
  assert.equal(parse('Paused', { 'mpris:trackid': '/com/spotify/track/short' }).trackUri, null);
  assert.equal(parse('Stopped', {}).kind, 'none');
  assert.equal(parse('Weird', {}).status, 'Stopped');
  assert.equal(parse(null, null).status, 'gone');
});

test('bridge: old-style ids and image URLs are mapped', () => {
  const ev = parse('Paused', {
    'mpris:trackid': `spotify:track:${ID}`,
    'mpris:artUrl': 'https://open.spotify.com/image/ab67616d0000b27304c43d2427758c85af5b65ad',
    'xesam:artist': 'Solo',
  });
  assert.equal(ev.trackUri, `spotify:track:${ID}`);
  assert.equal(ev.artUrl, 'https://i.scdn.co/image/ab67616d0000b27304c43d2427758c85af5b65ad');
  assert.deepEqual(ev.artists, ['Solo']);
  assert.equal(ev.lengthMs, 0);
  // trackid missing: fall back to xesam:url
  assert.equal(parse('Playing', { 'xesam:url': `https://open.spotify.com/track/${ID}` }).trackUri, `spotify:track:${ID}`);
});

// ---------------------------------------------------------------- helper side

test('sanitize keeps only checked fields', () => {
  const ok = sanitizeMprisEvent({ ...parse('Playing', SPOTIFY_MD), extra: 'x' });
  assert.equal(ok.type, 'mpris');
  assert.equal(ok.extra, undefined);
  assert.equal(ok.trackUri, `spotify:track:${ID}`);
  assert.equal(sanitizeMprisEvent({ status: 'Bogus' }), null);
  assert.equal(sanitizeMprisEvent(null), null);
  const bad = sanitizeMprisEvent({
    status: 'Paused', trackUri: 'spotify:track:../../x', kind: 'evil', title: 'a'.repeat(1000), artists: ['a', 3, '', 'b'],
    artUrl: 'https://evil.example/x.jpg', lengthMs: -5,
  });
  assert.equal(bad.trackUri, null);
  assert.equal(bad.kind, 'unknown');
  assert.equal(bad.title.length, 300);
  assert.deepEqual(bad.artists, ['a', 'b']);
  assert.equal(bad.artUrl, '');
  assert.equal(bad.lengthMs, 0);
});

test('default socket path maps a snap runtime dir back to the user dir', () => {
  assert.equal(defaultMprisSock({ XDG_RUNTIME_DIR: '/run/user/1000' }, 1000), '/run/user/1000/lp-turntable/mpris.sock');
  assert.equal(defaultMprisSock({ XDG_RUNTIME_DIR: '/run/user/1000/snap.node' }, 1000), '/run/user/1000/lp-turntable/mpris.sock');
  assert.equal(defaultMprisSock({}, 1234), '/run/user/1234/lp-turntable/mpris.sock');
});

test('socket server: events, permissions, long lines, absent on disconnect, stale file', async () => {
  const { dir, sock } = tmpSock();
  fs.mkdirSync(path.dirname(sock), { mode: 0o755 });
  fs.writeFileSync(sock, ''); // not a socket: must be left alone
  const events = [];
  let srv = startMprisServer({ sockPath: sock, onEvent: (e) => events.push(e) });
  await sleep(100);
  assert.equal(fs.lstatSync(sock).isFile(), true);
  srv.close();
  fs.unlinkSync(sock);

  // a stale socket file (bound, nobody listening: a crashed helper) is replaced
  const bind = spawnSync('python3', ['-I', '-c', 'import socket,sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])', sock]);
  assert.equal(bind.status, 0);
  assert.equal(fs.lstatSync(sock).isSocket(), true);
  srv = startMprisServer({ sockPath: sock, onEvent: (e) => events.push(e) });
  await sleep(150);
  assert.equal(fs.statSync(path.dirname(sock)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(sock).mode & 0o777, 0o600);

  const c = net.connect(sock);
  await new Promise((r) => c.on('connect', r));
  const ev = parse('Playing', SPOTIFY_MD);
  // one event split across writes, plus a junk line
  const line = JSON.stringify(ev);
  c.write(line.slice(0, 20));
  await sleep(20);
  c.write(line.slice(20) + '\nnot json\n' + JSON.stringify({ ...ev, status: 'Paused' }) + '\n');
  await sleep(80);
  assert.equal(srv.connected(), true);
  assert.deepEqual(events.map((e) => e.status), ['Playing', 'Paused']);
  assert.equal(events[0].trackUri, `spotify:track:${ID}`);

  // an over-long line drops the connection -> absent
  c.write('x'.repeat(MAX_LINE + 10));
  await new Promise((r) => c.on('close', r));
  await sleep(30);
  assert.equal(srv.connected(), false);
  assert.deepEqual(events.at(-1), absentEvent());

  // a second helper on the same path does not steal a live socket
  const other = [];
  const srv2 = startMprisServer({ sockPath: sock, onEvent: (e) => other.push(e) });
  await sleep(100);
  const c2 = net.connect(sock);
  await new Promise((r) => c2.on('connect', r));
  c2.write(JSON.stringify(ev) + '\n');
  await sleep(50);
  assert.equal(other.length, 0);
  assert.equal(events.at(-1).status, 'Playing');
  c2.destroy();
  srv2.close();
  srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('helper forwards the latest MPRIS state to WebSocket clients (new clients get it on connect)', async (t) => {
  const { dir, sock } = tmpSock();
  const port = 18000 + Math.floor(Math.random() * 2000);
  const helper = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    env: { ...process.env, LPV_CAPTURE: '0', PORT: String(port), LPV_MPRIS_SOCK: sock },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    helper.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 50 && !fs.existsSync(sock); i++) await sleep(50);
  const health = async () => (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
  assert.equal((await health()).mpris, 'absent');

  const open = () => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const msgs = [];
    ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
    ws.on('open', () => resolve({ ws, msgs }));
  });
  const a = await open();
  await sleep(100);
  assert.equal(a.msgs.find((m) => m.type === 'mpris').status, 'absent');

  const bridge = net.connect(sock);
  await new Promise((r) => bridge.on('connect', r));
  const sentAt = Date.now();
  bridge.write(JSON.stringify(parse('Playing', SPOTIFY_MD)) + '\n');
  let got = null;
  for (let i = 0; i < 100 && !got; i++) {
    got = a.msgs.find((m) => m.type === 'mpris' && m.status === 'Playing');
    if (!got) await sleep(10);
  }
  assert.ok(got, 'event reached the client');
  assert.ok(Date.now() - sentAt < 1000);
  assert.equal(got.trackUri, `spotify:track:${ID}`);
  assert.equal((await health()).mpris, 'connected');

  const b = await open();
  await sleep(100);
  assert.equal(b.msgs.find((m) => m.type === 'mpris').trackUri, `spotify:track:${ID}`);

  bridge.destroy();
  await sleep(100);
  assert.equal(a.msgs.at(-1).status, 'absent');
  a.ws.close();
  b.ws.close();
});

// ---------------------------------------------------------------- page decision

const ev = (status, id = ID) => ({ type: 'mpris', status, trackUri: id ? `spotify:track:${id}` : null, title: 'T', artists: ['A', 'B'], album: 'Al', artUrl: 'https://i.scdn.co/image/x', lengthMs: 1000 });
const shown = (id, isPlaying) => ({ trackUri: id ? `spotify:track:${id}` : null, isPlaying });
const NONE = { track: false, playing: null, confirm: false };

test('decide: a new track from another device is shown and confirmed', () => {
  assert.deepEqual(decideMpris({ ev: ev('Playing', ID2), prev: ev('Playing'), shown: shown(ID, true), busy: false }), { track: true, playing: true, confirm: true });
  assert.deepEqual(decideMpris({ ev: ev('Paused', ID2), prev: ev('Playing'), shown: shown(ID, true), busy: false }), { track: true, playing: false, confirm: true });
});

test('decide: play state only', () => {
  assert.deepEqual(decideMpris({ ev: ev('Paused'), prev: ev('Playing'), shown: shown(ID, true), busy: false }), { track: false, playing: false, confirm: true });
  assert.deepEqual(decideMpris({ ev: ev('Playing'), prev: ev('Paused'), shown: shown(ID, false), busy: false }), { track: false, playing: true, confirm: true });
});

test('decide: nothing to do when it already matches, repeats, first event, busy, unusable', () => {
  // our own pause echoed back by the app
  assert.deepEqual(decideMpris({ ev: ev('Paused'), prev: ev('Playing'), shown: shown(ID, false), busy: false }), NONE);
  assert.deepEqual(decideMpris({ ev: ev('Playing', ID2), prev: ev('Playing', ID2), shown: shown(ID, true), busy: false }), NONE);
  assert.deepEqual(decideMpris({ ev: ev('Paused', ID2), prev: undefined, shown: shown(ID, true), busy: false }), NONE);
  assert.deepEqual(decideMpris({ ev: ev('Playing', ID2), prev: ev('Playing'), shown: shown(ID, true), busy: true }), NONE);
  assert.deepEqual(decideMpris({ ev: ev('Playing', null), prev: ev('Playing'), shown: shown(ID, true), busy: false }), NONE);
  assert.deepEqual(decideMpris({ ev: ev('gone', null), prev: ev('Playing'), shown: shown(ID, true), busy: false }), NONE);
  assert.deepEqual(decideMpris({ ev: ev('Stopped'), prev: ev('Playing'), shown: shown(ID, true), busy: false }), NONE);
});

test('decide: the app appearing paused on an old track is not a change; appearing and playing is', () => {
  assert.deepEqual(decideMpris({ ev: ev('Paused', ID2), prev: ev('gone', null), shown: shown(ID, true), busy: false }), NONE);
  assert.deepEqual(decideMpris({ ev: ev('Paused', ID2), prev: absentEvent(), shown: shown(ID, true), busy: false }), NONE);
  assert.deepEqual(decideMpris({ ev: ev('Playing', ID2), prev: ev('gone', null), shown: shown(null, false), busy: false }), { track: true, playing: true, confirm: true });
  assert.equal(isUsable(ev('Paused')), true);
  assert.equal(isUsable(absentEvent()), false);
});

test('mprisTrack builds a player track and keeps album details of the same album', () => {
  const cur = { id: 'x', uri: 'spotify:track:x', album: 'Al', albumId: 'realAlbum', year: '1999', albumTracks: 12, image: 'https://i.scdn.co/image/x' };
  const t = mprisTrack(ev('Playing', ID2), cur);
  assert.equal(t.id, ID2);
  assert.equal(t.uri, `spotify:track:${ID2}`);
  assert.equal(t.name, 'T');
  assert.equal(t.artists, 'A, B');
  assert.equal(t.durationMs, 1000);
  assert.equal(t.image, 'https://i.scdn.co/image/x');
  assert.equal(t.albumId, 'realAlbum');
  assert.equal(t.year, '1999');
  assert.equal(t.fromMpris, true);
  const other = mprisTrack({ ...ev('Playing', ID2), album: 'Other', artUrl: 'https://i.scdn.co/image/y' }, cur);
  assert.notEqual(other.albumId, 'realAlbum');
  assert.equal(other.year, '');
});

// ---------------------------------------------------------------- player: MPRIS + scheduler (real timers)

function fakeDocument() {
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
}

async function makePlayer(serve) {
  fakeDocument();
  const { SpotifyPlayer } = await import('../public/js/player.js');
  const calls = [];
  const api = async (method, p, o) => {
    calls.push(`${method} ${p}`);
    return serve(method, p, o);
  };
  api.gate = { remaining: () => 0 };
  const player = new SpotifyPlayer(api);
  return { player, calls };
}

const rawTrack = (id, album = 'Al') => ({
  type: 'track', id, uri: `spotify:track:${id}`, name: `name-${id}`, duration_ms: 200000, artists: [{ name: 'A' }],
  album: { id: `alb-${album}`, uri: `spotify:album:alb${album}`, name: album, release_date: '2001-01-01', total_tracks: 10, images: [{ url: 'https://i.scdn.co/image/x', width: 640 }] },
});

test('player: MPRIS change shows at once, one confirming poll, rate-limited, ignored while a command is held', async () => {
  let current = rawTrack(ID);
  let playing = true;
  const { player, calls } = await makePlayer((method, p) => {
    if (p === '/me/player') return { is_playing: playing, progress_ms: 1000, item: current, device: { id: 'd', name: 'GS66', volume_percent: 50 } };
    return null;
  });
  const polls = () => calls.filter((c) => c === 'GET /me/player').length;
  player.start();
  await sleep(50);
  assert.equal(polls(), 1);
  assert.equal(player.track.id, ID);

  player.applyMpris(ev('Playing')); // first event: baseline only
  assert.equal(player.track.name, `name-${ID}`);

  // the phone skips to ID2
  current = rawTrack(ID2);
  const tracks = [];
  player.on('track', (t) => tracks.push(t));
  player.applyMpris(ev('Playing', ID2));
  assert.equal(player.track.id, ID2);
  assert.equal(player.track.name, 'T'); // from MPRIS, no request
  assert.equal(player.progressAt() < 100, true);
  assert.equal(polls(), 1);
  await sleep(MPRIS.CONFIRM_MS + 150);
  assert.equal(polls(), 2); // one confirmation
  assert.equal(player.track.name, `name-${ID2}`);
  assert.equal(player.track.year, '2001');
  assert.equal(tracks.length, 2); // MPRIS preview + enriched by the poll

  // a quick second change is confirmed no sooner than 3 s after the first
  playing = false;
  player.applyMpris(ev('Paused', ID2));
  assert.equal(player.isPlaying, false);
  await sleep(MPRIS.CONFIRM_MS + 150);
  assert.equal(polls(), 2);

  // a user command in flight: MPRIS echoes are ignored
  player._inflight = 1;
  player.applyMpris(ev('Playing', ID2));
  assert.equal(player.isPlaying, false);
  player._inflight = 0;
  player.stop();
});

test('player: a confirming poll that still shows the old track is Web API lag', async () => {
  let current = rawTrack(ID);
  const { player, calls } = await makePlayer((method, p) => (p === '/me/player' ? { is_playing: true, progress_ms: 1000, item: current } : null));
  player.start();
  await sleep(50);
  player.applyMpris(ev('Playing'));
  player.applyMpris(ev('Playing', ID2)); // Web API still says ID
  await sleep(MPRIS.CONFIRM_MS + 150);
  assert.equal(calls.filter((c) => c === 'GET /me/player').length, 2);
  assert.equal(player.track.id, ID2); // kept
  current = rawTrack(ID2);
  player.stop();
});

// ---------------------------------------------------------------- search -> album context

test('normalizeSearch keeps the album URI of tracks', () => {
  const res = normalizeSearch({ tracks: { items: [rawTrack(ID), { ...rawTrack(ID2), album: { name: 'x' } }] } });
  assert.equal(res.track[0].track.albumUri, 'spotify:album:albAl');
  assert.equal(res.track[1].track.albumUri, '');
  assert.equal(normalizeItem({ ...rawTrack(ID), album: { uri: 'javascript:x' } }).albumUri, '');
});
