// Demo mode (?demo=1): a fake, in-memory Spotify Web API behind the real
// SpotifyPlayer, generated album art, and synthetic 120 BPM audio frames.
// ?demo=1&empty=1 starts with no active device / nothing playing.
// ?demo=1&noscope=1 answers library/playlist writes and top items with 403 "Insufficient client scope".
// Rate limit: lpDemo.player.fake.next429 = <seconds> makes the next request answer 429 with that Retry-After.

import { SpotifyPlayer } from './player.js';
import { ApiError, RateGate } from './spotify.js';
import { mulberry32, clamp } from './lib/util.js';

const ALBUMS = [
  { id: 'demo-alb-1', name: '새벽의 라운지', artist: '월넛 트리오', hues: [28, 8], style: 'sun', date: '1997-03-12', tracks: 12 },
  { id: 'demo-alb-2', name: 'Blue Hour Sessions', artist: 'Han River Quartet', hues: [205, 180], style: 'rings', date: '2019-10-04', tracks: 9 },
  {
    id: 'demo-alb-3',
    name: '아주 긴 제목을 가진 앨범: 밤의 도시를 천천히 걷는 사람들을 위한 음악',
    artist: '도시의 산책자들',
    hues: [330, 275],
    style: 'stripes',
    date: '2024',
    tracks: 14,
  },
  { id: 'demo-show-1', name: '라운지 토크', artist: '데모 방송국', hues: [140, 95], style: 'sun' },
];

const CORE = [
  ['demo-t1', '따뜻한 먼지', 0, 192000],
  ['demo-t2', '호박색 불빛', 0, 227000],
  ['demo-t3', '느린 회전', 0, 211000],
  ['demo-t4', 'Midnight Groove', 1, 238000],
  ['demo-t5', '청색 시간', 1, 185000],
  ['demo-t6', 'Brass & Velvet', 1, 220000],
  ['demo-t7', '아주아주 긴 곡 제목이 들어가도 말줄임표로 깔끔하게 처리되는지 확인하기 위한 테스트 트랙', 2, 202000],
  ['demo-t8', '네온 산책', 2, 230000],
  ['demo-t9', '이미지 없는 트랙', 2, 195000, true],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Generated gradient album art as a JPEG data URL (browser only). */
function makeArt(album, seed) {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const g = c.getContext('2d');
  const rnd = mulberry32(seed);
  const [h1, h2] = album.hues;
  const lg = g.createLinearGradient(0, 0, S, S);
  lg.addColorStop(0, `hsl(${h1} 62% 46%)`);
  lg.addColorStop(1, `hsl(${h2} 58% 18%)`);
  g.fillStyle = lg;
  g.fillRect(0, 0, S, S);
  if (album.style === 'sun') {
    const rg = g.createRadialGradient(S * 0.62, S * 0.42, 10, S * 0.62, S * 0.42, S * 0.36);
    rg.addColorStop(0, `hsl(${h1 + 18} 90% 72%)`);
    rg.addColorStop(1, `hsla(${h1} 90% 50% / 0)`);
    g.fillStyle = rg;
    g.fillRect(0, 0, S, S);
    g.fillStyle = `hsla(${h2} 50% 10% / 0.7)`;
    for (let i = 0; i < 6; i++) g.fillRect(0, S * (0.68 + i * 0.05), S, S * 0.018);
  } else if (album.style === 'rings') {
    g.lineWidth = 7;
    for (let i = 0; i < 9; i++) {
      g.strokeStyle = `hsla(${h1 + i * 6} 70% ${50 + i * 4}% / ${0.25 + rnd() * 0.4})`;
      g.beginPath();
      g.arc(S * 0.3, S * 0.7, 40 + i * 34, 0, Math.PI * 2);
      g.stroke();
    }
  } else {
    for (let i = 0; i < 14; i++) {
      g.fillStyle = `hsla(${h1 + rnd() * 50} 75% ${40 + rnd() * 30}% / 0.55)`;
      g.save();
      g.translate(S / 2, S / 2);
      g.rotate(-0.5);
      g.fillRect(-S, -S + i * 80 + rnd() * 20, S * 2, 18 + rnd() * 26);
      g.restore();
    }
  }
  g.fillStyle = 'rgba(255,255,255,0.88)';
  g.font = '600 30px "Noto Serif", "Noto Sans CJK KR", serif';
  g.textBaseline = 'bottom';
  const title = album.name.length > 18 ? album.name.slice(0, 17) + '…' : album.name;
  g.fillText(title, 28, S - 52);
  g.font = '400 20px "Noto Sans CJK KR", system-ui, sans-serif';
  g.fillStyle = 'rgba(255,255,255,0.7)';
  g.fillText(album.artist, 28, S - 22);
  return c.toDataURL('image/jpeg', 0.86);
}

class FakeSpotify {
  constructor({ empty = false, noscope = false } = {}) {
    this.noscope = noscope;
    this.next429 = 0;
    this.requests = 0;
    this.arts = ALBUMS.map((a, i) => makeArt(a, 11 + i * 7));
    this.tracks = new Map();
    for (const [id, name, ai, dur, noImage] of CORE) this.tracks.set(id, { id, name, album: ai, dur, noImage: !!noImage });
    // Liked-song fillers (exercise pagination).
    for (let i = 0; i < 58; i++) {
      const id = `demo-l${i + 1}`;
      this.tracks.set(id, { id, name: `좋아요 곡 ${i + 1}`, album: i % 3, dur: 180000 + ((i * 7919) % 60000) });
    }
    this.episode = { id: 'demo-e1', name: '레코드 수집 이야기 — 첫 번째 상자', dur: 1500000 };
    this.liked = ['demo-t2', 'demo-t4', 'demo-t7', ...Array.from({ length: 58 }, (_, i) => `demo-l${i + 1}`)];
    this.playlists = [
      { id: 'demo-pl-1', name: '저녁의 바이닐', owner: 'demo-user', tracks: CORE.map((c) => c[0]) },
      { id: 'demo-pl-2', name: '주말 아침', owner: 'demo-user', tracks: ['demo-t5', 'demo-t1', 'demo-t8', 'demo-t3'], legacy: true },
      { id: 'demo-pl-3', name: '친구의 재즈 셀렉션', owner: 'friend-42', ownerName: '재즈친구', tracks: ['demo-t4', 'demo-t6', 'demo-t2'] },
    ];
    for (let i = 0; i < 21; i++) {
      const list = this.liked.slice(3 + i * 2, 3 + i * 2 + 6);
      this.playlists.push({ id: `demo-mix-${i + 1}`, name: `데일리 믹스 ${i + 1}`, owner: 'demo-user', tracks: list });
    }
    // Recently played with the context each play came from (null = none); repeats exercise the landing's dedupe.
    this.history = [
      { id: 'demo-t3', ctx: 'spotify:playlist:demo-pl-1' },
      { id: 'demo-e1', ctx: null },
      { id: 'demo-t5', ctx: 'spotify:album:demo-alb-2' },
      { id: 'demo-t1', ctx: 'spotify:playlist:demo-pl-1' },
      { id: 'demo-t8', ctx: 'spotify:artist:demo-art-3' },
      { id: 'demo-t6', ctx: null },
      { id: 'demo-t2', ctx: 'spotify:playlist:demo-pl-3' },
      { id: 'demo-t4', ctx: 'spotify:playlist:37i9dQZF1DXdemoEditorial' },
      { id: 'demo-t9', ctx: 'spotify:album:demo-alb-3' },
      { id: 'demo-l5', ctx: 'spotify:user:demo-user:collection' },
    ];
    this.top = ['demo-t4', 'demo-t2', 'demo-l7', 'demo-t7', 'demo-t1', 'demo-l12', 'demo-t5', 'demo-l3', 'demo-t8', 'demo-t6', 'demo-l20', 'demo-t3'];
    this.savedAlbums = [1, 0, 2];
    this.volume = 62;
    this.deviceActive = !empty;
    this.list = CORE.map((c) => c[0]);
    this.contextUri = 'spotify:playlist:demo-pl-1';
    this.index = empty ? -1 : 0;
    this.playing = !empty;
    this.pos = empty ? 0 : 20000;
    this.posAt = Date.now();
  }

  // ---- raw JSON builders ----
  image(ai) {
    return [{ url: this.arts[ai], width: 512, height: 512 }];
  }
  rawTrack(id) {
    if (id === this.episode.id) {
      const e = this.episode;
      return {
        type: 'episode', id: e.id, uri: `spotify:episode:${e.id}`, name: e.name, duration_ms: e.dur, images: [],
        show: { id: ALBUMS[3].id, name: ALBUMS[3].name, publisher: ALBUMS[3].artist, images: this.image(3) },
      };
    }
    const t = this.tracks.get(id);
    if (!t) return null;
    const a = ALBUMS[t.album];
    return {
      type: 'track', id: t.id, uri: `spotify:track:${t.id}`, name: t.name, duration_ms: t.dur,
      artists: [{ id: `demo-art-${t.album + 1}`, uri: `spotify:artist:demo-art-${t.album + 1}`, name: a.artist }],
      album: { id: a.id, uri: `spotify:album:${a.id}`, name: a.name, release_date: a.date, total_tracks: a.tracks, images: t.noImage ? [] : this.image(t.album) },
    };
  }
  idFromUri(uri) {
    return String(uri || '').split(':').pop();
  }
  currentId() {
    return this.index >= 0 ? this.list[this.index] : null;
  }
  duration(id) {
    if (id === this.episode.id) return this.episode.dur;
    const t = this.tracks.get(id);
    return t ? t.dur : 0;
  }
  progress() {
    return this.pos + (this.playing ? Date.now() - this.posAt : 0);
  }
  setPos(ms) {
    this.pos = ms;
    this.posAt = Date.now();
  }
  /** Advance through the list when tracks end (lazy, on each request). */
  tick() {
    let id = this.currentId();
    let guard = 0;
    while (id && this.playing && this.progress() >= this.duration(id) && guard++ < 50) {
      const over = this.progress() - this.duration(id);
      this.index = (this.index + 1) % this.list.length;
      id = this.currentId();
      this.setPos(over);
      this.pushHistory(id);
    }
  }
  pushHistory(id) {
    this.history = [{ id, ctx: this.contextUri }, ...this.history.filter((h) => h.id !== id)].slice(0, 30);
  }
  load(list, index, contextUri) {
    this.list = list;
    this.index = clamp(index, 0, list.length - 1);
    this.contextUri = contextUri;
    this.setPos(0);
    this.playing = true;
    this.pushHistory(this.currentId());
  }
  device() {
    return { id: 'demo-gs66', name: 'GS66 Stealth (데모)', type: 'Computer', volume_percent: this.volume, supports_volume: true, is_active: this.deviceActive, is_restricted: false };
  }
  requireDevice(query) {
    if (query && query.device_id) this.deviceActive = true;
    if (!this.deviceActive) throw new ApiError(404, 'NO_ACTIVE_DEVICE', 'Player command failed: No active device found');
  }
  page(arr, query, map) {
    const limit = Number(query.limit) || 20;
    const offset = Number(query.offset) || 0;
    const slice = arr.slice(offset, offset + limit);
    return { items: slice.map(map), total: arr.length, limit, offset, next: offset + limit < arr.length ? `https://api.spotify.com/v1/demo?offset=${offset + limit}` : null };
  }
  rawPlaylist(p) {
    const first = this.tracks.get(p.tracks[0]);
    const out = {
      id: p.id, uri: `spotify:playlist:${p.id}`, name: p.name, collaborative: false,
      owner: { id: p.owner, display_name: p.ownerName || '데모' },
      images: first ? this.image(first.album) : [],
    };
    if (p.legacy) out.tracks = { total: p.tracks.length };
    else out.items = { total: p.tracks.length };
    return out;
  }

  rawAlbum(ai) {
    const a = ALBUMS[ai];
    return {
      type: 'album', id: a.id, uri: `spotify:album:${a.id}`, name: a.name, release_date: a.date || '',
      artists: [{ name: a.artist }], images: this.image(ai),
    };
  }
  rawArtist(ai) {
    const a = ALBUMS[ai];
    return { type: 'artist', id: `demo-art-${ai + 1}`, uri: `spotify:artist:demo-art-${ai + 1}`, name: a.artist, images: this.image(ai) };
  }
  albumTracks(ai) {
    return [...this.tracks.values()].filter((t) => t.album === ai && t.id.startsWith('demo-t')).map((t) => t.id);
  }
  /** Fake search: case-insensitive substring over names and artists (real API: <= 10 per type). */
  search(q) {
    const needle = String(q || '').trim().toLowerCase();
    const has = (...xs) => xs.some((x) => String(x || '').toLowerCase().includes(needle));
    const albums = [0, 1, 2].filter((ai) => has(ALBUMS[ai].name, ALBUMS[ai].artist));
    const tracks = [...this.tracks.values()].filter((t) => has(t.name, ALBUMS[t.album].artist)).slice(0, 10);
    return {
      tracks: { items: tracks.map((t) => this.rawTrack(t.id)), total: tracks.length },
      albums: { items: albums.map((ai) => this.rawAlbum(ai)), total: albums.length },
      artists: { items: albums.map((ai) => this.rawArtist(ai)), total: albums.length },
      // Spotify can send null entries in playlist search results.
      playlists: { items: [null, ...this.playlists.filter((p) => has(p.name)).slice(0, 10).map((p) => this.rawPlaylist(p))], total: 0 },
    };
  }
  /** Track ids of a context URI (playlist, album, artist), or null. */
  contextTracks(uri) {
    const [, kind, id] = String(uri || '').split(':');
    if (kind === 'playlist') {
      const pl = this.playlists.find((p) => p.id === id);
      return pl ? pl.tracks.slice() : null;
    }
    const ai = kind === 'album' ? ALBUMS.findIndex((a) => a.id === id) : kind === 'artist' ? Number(id.split('-').pop()) - 1 : -1;
    return ai >= 0 && ai < 3 ? this.albumTracks(ai) : null;
  }
  scopeCheck() {
    if (this.noscope) throw new ApiError(403, '', 'Insufficient client scope');
  }

  async handle(method, path, opts = {}) {
    await sleep(70 + Math.random() * 190);
    this.requests++;
    if (this.next429 > 0) {
      const sec = this.next429;
      this.next429 = 0;
      throw new ApiError(429, 'RATE_LIMITED', 'API rate limit exceeded', sec * 1000);
    }
    this.tick();
    const q = opts.query || {};
    const body = opts.body || {};
    const route = `${method} ${path.split('?')[0]}`;
    switch (route) {
      case 'GET /me':
        return { id: 'demo-user', display_name: '데모 사용자' };
      case 'GET /me/player': {
        if (!this.deviceActive || !this.currentId()) return null;
        const id = this.currentId();
        return {
          is_playing: this.playing, progress_ms: Math.round(this.progress()), item: this.rawTrack(id),
          device: this.device(), context: this.contextUri ? { uri: this.contextUri } : null,
          currently_playing_type: id === this.episode.id ? 'episode' : 'track',
        };
      }
      case 'GET /me/player/devices':
        return { devices: [this.device()] };
      case 'PUT /me/player':
        this.deviceActive = true;
        if (body.play) {
          if (!this.currentId()) this.load(CORE.map((c) => c[0]), 0, 'spotify:playlist:demo-pl-1');
          this.setPos(this.progress());
          this.playing = true;
        }
        return null;
      case 'PUT /me/player/play': {
        this.requireDevice(q);
        if (body.uris) {
          const ids = body.uris.map((u) => this.idFromUri(u));
          this.load(ids, (body.offset && body.offset.position) || 0, null);
        } else if (body.context_uri) {
          const list = this.contextTracks(body.context_uri);
          if (!list || !list.length) throw new ApiError(404, '', 'Context not found');
          let idx = 0;
          if (body.offset && body.offset.uri) {
            const id = this.idFromUri(body.offset.uri);
            // The demo's albums list only the core tracks; a filler track of that album starts it.
            if (!list.includes(id) && this.tracks.has(id)) list.unshift(id);
            idx = Math.max(0, list.indexOf(id));
          }
          else if (body.offset && Number.isFinite(body.offset.position)) idx = body.offset.position;
          this.load(list, idx, body.context_uri);
        } else {
          if (!this.currentId()) throw new ApiError(404, 'NO_ACTIVE_DEVICE', 'Nothing to resume');
          this.setPos(this.progress());
          this.playing = true;
        }
        if (Number.isFinite(body.position_ms)) this.setPos(body.position_ms);
        return null;
      }
      case 'PUT /me/player/pause':
        this.requireDevice(q);
        this.setPos(this.progress());
        this.playing = false;
        return null;
      case 'POST /me/player/next':
        this.requireDevice(q);
        if (this.currentId()) {
          this.index = (this.index + 1) % this.list.length;
          this.setPos(0);
          this.pushHistory(this.currentId());
        }
        return null;
      case 'POST /me/player/previous':
        this.requireDevice(q);
        if (this.currentId()) {
          if (this.progress() < 3000) this.index = (this.index - 1 + this.list.length) % this.list.length;
          this.setPos(0);
          this.pushHistory(this.currentId());
        }
        return null;
      case 'PUT /me/player/seek': {
        this.requireDevice(q);
        const id = this.currentId();
        this.setPos(clamp(Number(q.position_ms) || 0, 0, id ? this.duration(id) : 0));
        return null;
      }
      case 'PUT /me/player/volume':
        this.requireDevice(q);
        this.volume = clamp(Math.round(Number(q.volume_percent) || 0), 0, 100);
        return null;
      case 'GET /me/player/queue': {
        const id = this.currentId();
        const queue = [];
        if (id) for (let i = 1; i <= Math.min(10, this.list.length - 1); i++) queue.push(this.rawTrack(this.list[(this.index + i) % this.list.length]));
        return { currently_playing: id ? this.rawTrack(id) : null, queue };
      }
      case 'GET /me/player/recently-played':
        return {
          items: this.history.slice(0, Number(q.limit) || 20).map((h, i) => ({
            track: this.rawTrack(h.id), played_at: new Date(Date.now() - i * 240000).toISOString(),
            context: h.ctx ? { type: h.ctx.split(':')[1] === 'user' ? 'collection' : h.ctx.split(':')[1], uri: h.ctx } : null,
          })),
        };
      case 'GET /me/top/tracks':
        this.scopeCheck();
        return this.page(this.top, q, (id) => this.rawTrack(id));
      case 'GET /me/albums':
        return this.page(this.savedAlbums, q, (ai) => ({ added_at: '2026-11-20T00:00:00Z', album: this.rawAlbum(ai) }));
      case 'GET /me/playlists':
        return this.page(this.playlists, q, (p) => this.rawPlaylist(p));
      case 'GET /me/tracks':
        return this.page(this.liked, q, (id) => ({ added_at: '2026-12-01T00:00:00Z', track: this.rawTrack(id) }));
      case 'GET /search':
        if (!q.q || !q.type) throw new ApiError(400, '', 'No search query');
        return this.search(q.q);
      case 'POST /me/player/queue': {
        this.requireDevice(q);
        const id = this.idFromUri(q.uri);
        if (!this.rawTrack(id)) throw new ApiError(400, '', 'Invalid uri');
        if (!this.currentId()) throw new ApiError(404, 'NO_ACTIVE_DEVICE', 'No active device found');
        this.list = this.list.slice();
        this.list.splice(this.index + 1, 0, id);
        return null;
      }
      case 'GET /me/library/contains':
        return String(q.uris || '').split(',').map((u) => this.liked.includes(this.idFromUri(u)));
      case 'PUT /me/library':
      case 'DELETE /me/library': {
        this.scopeCheck();
        for (const u of String(q.uris || '').split(',')) {
          const id = this.idFromUri(u);
          this.liked = this.liked.filter((x) => x !== id);
          if (method === 'PUT') this.liked.unshift(id);
        }
        return null;
      }
      default: {
        const add = /^\/playlists\/([^/]+)\/items$/.exec(path);
        if (method === 'POST' && add) {
          this.scopeCheck();
          const pl = this.playlists.find((p) => p.id === decodeURIComponent(add[1]));
          if (!pl) throw new ApiError(404, '', 'Not found');
          if (pl.owner !== 'demo-user') throw new ApiError(403, '', 'Forbidden');
          pl.tracks.push(...(body.uris || []).map((u) => this.idFromUri(u)));
          return { snapshot_id: `demo-${pl.tracks.length}` };
        }
        const m = /^\/playlists\/([^/]+)\/items$/.exec(path);
        if (method === 'GET' && m) {
          const pl = this.playlists.find((p) => p.id === decodeURIComponent(m[1]));
          if (!pl) throw new ApiError(404, '', 'Not found');
          if (pl.owner !== 'demo-user') throw new ApiError(403, '', 'Forbidden');
          // One playlist uses the pre-2026 `track` key to exercise both shapes.
          return this.page(pl.tracks, q, (id) => (pl.legacy ? { track: this.rawTrack(id) } : { item: this.rawTrack(id) }));
        }
        throw new ApiError(404, '', `demo: unknown route ${route}`);
      }
    }
  }
}

export class DemoPlayer extends SpotifyPlayer {
  constructor(opts = {}) {
    const fake = new FakeSpotify(opts);
    // Same rate-limit discipline as the real client: nothing is "sent" while blocked.
    const gate = new RateGate();
    const api = async (method, path, o) => {
      gate.check();
      try {
        const res = await fake.handle(method, path, o);
        gate.noteOk();
        return res;
      } catch (e) {
        if (e.status === 429) throw new ApiError(429, 'RATE_LIMITED', e.message, gate.note429(e.retryAfterMs / 1000));
        throw e;
      }
    };
    api.gate = gate;
    super(api, { kind: 'demo' });
    this.fake = fake;
  }
}

/**
 * Synthetic audio frames (~60 fps) for demo mode while the helper gives no
 * real audio: kick at 120 BPM locked to track position + noisy bands.
 */
export class SyntheticAudio {
  constructor(feed, player) {
    this.feed = feed;
    this.player = player;
    this.timer = null;
    this.bands = new Array(32).fill(0);
    this.frame = { type: 'frame', t: 0, silent: true, rms: 0, rmsL: 0, rmsR: 0, bass: 0, mid: 0, treble: 0, bands: this.bands, beat: false, beatStrength: 0, flux: 0, bpm: 120 };
    this.lastBeat = -1;
    this.walk = new Float32Array(32);
    this.rand = mulberry32(99);
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 1000 / 60);
  }
  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }
  tick() {
    if (document.hidden) return;
    const feed = this.feed;
    if (feed.hasLiveSource()) {
      feed.syntheticActive = false;
      return;
    }
    feed.syntheticActive = true;
    const f = this.frame;
    const p = this.player;
    const rnd = this.rand;
    f.t = Date.now();
    if (!p.isPlaying || !p.track) {
      f.silent = true;
      f.beat = false;
      f.rms = f.rmsL = f.rmsR = f.bass = f.mid = f.treble = f.flux = 0;
      this.bands.fill(0);
      feed.push(f, 'synthetic');
      return;
    }
    const prog = p.progressAt();
    const beatIdx = Math.floor(prog / 500);
    const phase = prog % 500;
    const kick = Math.exp(-phase / 110);
    const hat = Math.exp(-((prog + 250) % 500) / 45);
    f.beat = beatIdx !== this.lastBeat && phase < 60;
    if (f.beat) this.lastBeat = beatIdx;
    f.beatStrength = f.beat ? 0.6 + rnd() * 0.35 : 0;
    const bar = Math.floor(prog / 2000) % 4;
    let lo = 0;
    let mi = 0;
    let hi = 0;
    for (let i = 0; i < 32; i++) {
      this.walk[i] = clamp(this.walk[i] + (rnd() - 0.5) * 0.08, 0, 1);
      let v;
      if (i < 6) v = 0.25 + 0.7 * kick * (1 - i * 0.08);
      else if (i < 22) v = 0.18 + 0.35 * this.walk[i] + (bar === 3 ? 0.1 : 0) + 0.12 * kick;
      else v = 0.08 + 0.45 * hat * (0.5 + rnd() * 0.5) + 0.1 * this.walk[i];
      v = clamp(v, 0, 1);
      // fast attack, slow release
      this.bands[i] = v > this.bands[i] ? v : this.bands[i] * 0.9 + v * 0.1;
      if (i < 6) lo += this.bands[i];
      else if (i < 22) mi += this.bands[i];
      else hi += this.bands[i];
    }
    f.bass = lo / 6;
    f.mid = mi / 16;
    f.treble = hi / 10;
    f.rms = clamp(0.18 + 0.4 * f.bass + 0.2 * f.mid, 0, 1);
    f.rmsL = clamp(f.rms * (1 + 0.06 * Math.sin(prog / 700)), 0, 1);
    f.rmsR = clamp(f.rms * (1 - 0.06 * Math.sin(prog / 900)), 0, 1);
    f.flux = kick * 0.3;
    f.silent = false;
    feed.push(f, 'synthetic');
  }
}
