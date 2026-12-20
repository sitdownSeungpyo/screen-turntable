import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { POLL, nextPollDelay } from '../public/js/lib/schedule.js';
import { RateGate, createSpotifyApi } from '../public/js/spotify.js';
import { blockedMessage, friendlyError } from '../public/js/player.js';

const base = { hidden: false, blockedMs: 0, night: false, active: true, playing: true, remainingMs: null, error: null };

test('poll interval by state', () => {
  assert.equal(nextPollDelay(base), 10000);
  assert.equal(nextPollDelay({ ...base, playing: false }), 30000);
  assert.equal(nextPollDelay({ ...base, active: false, playing: false }), 30000);
  assert.equal(nextPollDelay({ ...base, playing: false, night: true }), 60000);
  assert.equal(nextPollDelay({ ...base, hidden: true }), null);
});

test('one extra poll ~1 s after the predicted track end', () => {
  assert.equal(nextPollDelay({ ...base, remainingMs: 4000 }), 5000);
  assert.equal(nextPollDelay({ ...base, remainingMs: 0 }), 1000);
  assert.equal(nextPollDelay({ ...base, remainingMs: 60000 }), 10000);
  assert.equal(nextPollDelay({ ...base, playing: false, remainingMs: 4000 }), 30000);
});

test('a rate-limit block wins over everything but a hidden page', () => {
  assert.equal(nextPollDelay({ ...base, blockedMs: 18302000 }), 18302000 + POLL.BLOCK_SLACK_MS);
  assert.equal(nextPollDelay({ ...base, blockedMs: 5000, remainingMs: 100 }), 5500);
  assert.equal(nextPollDelay({ ...base, blockedMs: 5000, hidden: true }), null);
});

test('errors slow down', () => {
  assert.equal(nextPollDelay({ ...base, error: 'network' }), 10000);
  assert.equal(nextPollDelay({ ...base, error: 'other' }), 15000);
  assert.equal(nextPollDelay({ ...base, playing: false, error: 'other' }), 30000);
  assert.equal(nextPollDelay({ ...base, error: 'other', remainingMs: 0 }), 15000);
});

test('RateGate blocks, never shrinks, and grows its fallback without Retry-After', () => {
  let now = 0;
  const g = new RateGate(() => now);
  const seen = [];
  g.on('change', (u) => seen.push(u));
  assert.equal(g.blocked, false);
  g.check();
  assert.equal(g.note429(120), 120000);
  assert.equal(g.remaining(), 120000);
  assert.throws(() => g.check(), (e) => e.status === 429 && e.retryAfterMs === 120000);
  g.block(1000);
  assert.equal(g.remaining(), 120000, 'shorter block ignored');
  now = 120000;
  assert.equal(g.blocked, false);
  g.noteOk();
  assert.equal(g.note429(NaN), 60000);
  assert.equal(g.note429(undefined), 120000);
  g.blockUntil(now + 5000);
  assert.deepEqual(seen, [120000, 180000, 240000]);
});

test('blocked message rounds minutes up', () => {
  assert.equal(blockedMessage(18302000), 'Spotify 요청 한도에 걸렸어요. 약 306분 뒤에 다시 돼요');
  assert.equal(blockedMessage(61000), 'Spotify 요청 한도에 걸렸어요. 약 2분 뒤에 다시 돼요');
  assert.equal(blockedMessage(1000), 'Spotify 요청 한도에 걸렸어요. 약 1분 뒤에 다시 돼요');
  assert.equal(friendlyError({ status: 429, retryAfterMs: 120000 }), 'Spotify 요청 한도에 걸렸어요. 약 2분 뒤에 다시 돼요');
});

// ---- the real SpotifyPlayer scheduler + real api client against a fake fetch, 10 simulated minutes ----

const TRACK_MS = 210000;

function fakeSpotify() {
  const s = { playing: true, startedAt: 0, pausedPos: 0, calls: [], status429: null };
  s.fetch = async (url, init) => {
    const u = new URL(url);
    s.calls.push({ t: Date.now(), method: init.method, path: u.pathname });
    if (s.status429 !== null) {
      return new Response('{"error":{"status":429}}', { status: 429, headers: { 'Retry-After': String(s.status429) } });
    }
    if (u.pathname === '/sp/v1/me/player') {
      const pos = s.playing ? Date.now() - s.startedAt : s.pausedPos;
      const n = Math.floor(pos / TRACK_MS);
      const body = {
        is_playing: s.playing,
        progress_ms: pos % TRACK_MS,
        item: { type: 'track', id: `t${n}`, uri: `spotify:track:t${n}`, name: `T${n}`, duration_ms: TRACK_MS, artists: [], album: { images: [] } },
        device: { id: 'd', name: 'GS66', type: 'Computer', volume_percent: 50, is_active: true },
      };
      return new Response(JSON.stringify(body), { status: 200 });
    }
    if (u.pathname === '/sp/v1/me/library/contains') return new Response('[false]', { status: 200 });
    return new Response(null, { status: 204 });
  };
  return s;
}

async function simulate(minutes, setup) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const realPerf = globalThis.performance;
  Object.defineProperty(globalThis, 'performance', { value: { now: () => Date.now() }, configurable: true, writable: true });
  globalThis.location = { origin: 'http://127.0.0.1:8799' };
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  const sp = fakeSpotify();
  sp.startedAt = Date.now() - 20000;
  globalThis.fetch = sp.fetch;
  const { SpotifyPlayer } = await import('../public/js/player.js');
  const api = createSpotifyApi(async () => 'token');
  const player = new SpotifyPlayer(api);
  const flush = () => new Promise((r) => setImmediate(r));
  try {
    if (setup) setup({ player, sp, api });
    player.start();
    for (let t = 0; t < minutes * 60000; t += 100) {
      mock.timers.tick(100);
      for (let i = 0; i < 5; i++) await flush();
    }
    player.stop();
  } finally {
    mock.timers.reset();
    Object.defineProperty(globalThis, 'performance', { value: realPerf, configurable: true, writable: true });
  }
  return { sp, player, api };
}

const perMin = (calls, min, path = '/sp/v1/me/player') => calls.filter((c) => c.path === path).length / min;

test('budget: playing <= ~7 player polls/min, <= 10 requests/min in total', async () => {
  const { sp } = await simulate(10);
  const polls = perMin(sp.calls, 10);
  const all = sp.calls.length / 10;
  console.log(`playing: ${polls.toFixed(1)} GET /me/player per min, ${all.toFixed(1)} requests/min total (incl. 1 contains per track)`);
  assert.ok(polls >= 6 && polls <= 7.5, `polls/min ${polls}`);
  assert.ok(all <= 10, `total/min ${all}`);
  // every track change was seen within ~2 s of its real start
  for (let n = 1; n * TRACK_MS < 600000 - 20000; n++) {
    const end = 1_000_000 - 20000 + n * TRACK_MS;
    const first = sp.calls.find((c) => c.path === '/sp/v1/me/player' && c.t >= end);
    assert.ok(first && first.t - end <= 2000, `track ${n} end poll at +${first && first.t - end} ms`);
  }
});

test('budget: paused 2/min, night 1/min, hidden 0', async () => {
  const paused = await simulate(10, ({ sp }) => {
    sp.playing = false;
    sp.pausedPos = 5000;
  });
  const p = perMin(paused.sp.calls, 10);
  const night = await simulate(10, ({ sp, player }) => {
    sp.playing = false;
    player.setNight(true);
  });
  const n = perMin(night.sp.calls, 10);
  const hidden = await simulate(5, () => {
    globalThis.document.hidden = true;
  });
  console.log(`paused: ${p.toFixed(1)}/min, night: ${n.toFixed(1)}/min, hidden: ${hidden.sp.calls.length} requests in 5 min`);
  assert.ok(p <= 2.1, `paused ${p}`);
  assert.ok(n <= 1.1, `night ${n}`);
  assert.equal(hidden.sp.calls.length, 0);
});

test('a 429 with Retry-After stops every request (polls and commands) until it expires', async () => {
  let blockedAt = null;
  const { sp, api } = await simulate(6, ({ sp, player, api }) => {
    sp.status429 = 120;
    api.gate.on('change', (until) => {
      if (blockedAt === null) blockedAt = Date.now();
      // upstream is fine again once the block is over
      setTimeout(() => (sp.status429 = null), until - Date.now());
    });
    // a user command in the middle of the block must not reach the network
    setTimeout(() => player.next(), 60000);
  });
  const during = sp.calls.filter((c) => c.t > blockedAt && c.t < blockedAt + 120000);
  const after = sp.calls.filter((c) => c.t >= blockedAt + 120000);
  console.log(`429 Retry-After 120: ${during.length} requests during the block, first poll ${after[0].t - blockedAt - 120000} ms after it`);
  assert.equal(sp.calls.filter((c) => c.t <= blockedAt).length, 1, 'exactly the one request that got the 429');
  assert.equal(during.length, 0);
  assert.ok(after.length > 0 && after[0].t - blockedAt - 120000 <= 1000);
  assert.equal(api.gate.blocked, false);
});
