// "검색" tab landing (before anything is typed): a few rows of the user's own
// music, like the Spotify app's home. New apps get no recommendations,
// featured/category playlists or new releases (Nov 2024 / Feb 2026 Web API
// changes), so the rows are built from the user's library and history only.
//
// Budget: at most 4 Web API requests per open (one per row), each row cached
// POLL.HOME_CACHE_MS; fetched only while the landing is shown; nothing is sent
// while the RateGate blocks. "자주 듣는 곡" needs user-top-read: with an older
// token it costs no request and shows a re-login card instead.
// The row shaping below is DOM-free and unit-tested.

import { normalizeItem, normalizePlaylist, toSleeve, albumSleeve, isLocalUri } from './lib/normalize.js';
import { POLL } from './lib/schedule.js';
import { isScopeError, friendlyError, blockedMessage } from './player.js';

export const HOME_ROWS = [
  ['recent', '최근 들은 음악'],
  ['top', '자주 듣는 곡'],
  ['playlists', '내 플레이리스트'],
  ['albums', '저장한 앨범'],
];
export const TOP_SCOPE = 'user-top-read';
const ROW_MAX = 20;

const trackSleeve = (t) => {
  const s = toSleeve(normalizeItem(t));
  return s && !s.track.isLocal && !isLocalUri(s.uri) ? s : null;
};

/**
 * GET /me/player/recently-played -> sleeves, newest first, one per context:
 * a play from an album / own-library playlist / artist shows that context's
 * sleeve, otherwise (no context, liked songs, unknown playlist) the track.
 * The API's context carries only {type, uri}: names and art come from the
 * track's album, the track's artists, or the user's playlists (byUri).
 */
export function recentRow(json, byUri = new Map(), max = ROW_MAX) {
  const out = [];
  const seen = new Set();
  for (const e of (json && json.items) || []) {
    const t = e && (e.track || e.item);
    if (!t || !t.uri || t.is_local || isLocalUri(t.uri)) continue;
    const ctx = e.context && typeof e.context.uri === 'string' ? e.context : null;
    const kind = ctx ? String(ctx.type || ctx.uri.split(':')[1] || '') : '';
    let s = null;
    if (kind === 'album' && t.album && t.album.uri === ctx.uri) {
      s = albumSleeve(t.album);
    } else if (kind === 'playlist' && byUri.has(ctx.uri)) {
      s = byUri.get(ctx.uri);
    } else if (kind === 'artist') {
      const a = (t.artists || []).find((x) => x && x.uri === ctx.uri);
      if (a) s = { kind: 'artist', id: a.id || '', uri: ctx.uri, name: a.name || '이름 없음', sub: '아티스트', image: '' };
    }
    if (!s) s = trackSleeve(t);
    if (!s || seen.has(s.uri)) continue;
    seen.add(s.uri);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/** GET /me/top/tracks -> track sleeves (local files dropped, de-duplicated). */
export function topTracksRow(json, max = ROW_MAX) {
  const seen = new Set();
  const out = [];
  for (const t of (json && json.items) || []) {
    const s = trackSleeve(t);
    if (s && !seen.has(s.uri)) {
      seen.add(s.uri);
      out.push(s);
    }
  }
  return out.slice(0, max);
}

/** GET /me/albums -> album sleeves. */
export function albumsRow(json, max = ROW_MAX) {
  return ((json && json.items) || []).map((e) => albumSleeve(e && e.album)).filter(Boolean).slice(0, max);
}

/**
 * GET /me/playlists -> playlist sleeves. meId unknown (GET /me not fetched yet,
 * not worth a request here): own = null, i.e. "not known".
 */
export function playlistsRow(json, meId, max = ROW_MAX) {
  return ((json && json.items) || [])
    .map((p) => (p && p.uri ? normalizePlaylist(p, meId) : null))
    .filter(Boolean)
    .map((p) => (meId ? p : { ...p, own: null }))
    .slice(0, max);
}

/**
 * Landing data with a per-row cache. load() sends at most one request per
 * row that is missing, older than ttl, or failed last time (≤ 4 in total).
 * rows(): [{key, title, state: 'ok'|'scope'|'error', items, error}] in HOME_ROWS order.
 */
export class HomeFeed {
  /** player: SpotifyPlayer (api, hasScope, blockedMs, _me). */
  constructor(player, { now = () => Date.now(), ttl = POLL.HOME_CACHE_MS } = {}) {
    this.player = player;
    this.now = now;
    this.ttl = ttl;
    this.cache = new Map(); // key -> {at, state, items, error}
    this.loading = null; // Promise while a load runs
    this.version = 0; // bumps whenever rows() may have changed
    this.blocked = ''; // message when the last load was skipped because of a rate-limit block
  }

  _fresh(key) {
    const c = this.cache.get(key);
    return !!c && c.state !== 'error' && this.now() - c.at < this.ttl;
  }

  /** Keys that would be requested now. */
  staleKeys() {
    return HOME_ROWS.map(([k]) => k).filter((k) => !(k === 'top' && !this.player.hasScope(TOP_SCOPE)) && !this._fresh(k));
  }

  /** Everything cached and fresh: nothing to send. */
  isFresh() {
    return this.staleKeys().length === 0;
  }

  /** Any row known at all (fresh or not): show it while a refresh runs. */
  hasData() {
    return this.rows().length > 0;
  }

  rows() {
    return HOME_ROWS.map(([key, title]) => {
      if (key === 'top' && !this.player.hasScope(TOP_SCOPE)) return { key, title, state: 'scope', items: [], error: '' };
      const c = this.cache.get(key);
      return c ? { key, title, state: c.state, items: c.items, error: c.error } : null;
    }).filter(Boolean);
  }

  load() {
    if (this.loading) return this.loading;
    const ms = this.player.blockedMs;
    if (ms > 0) {
      const msg = blockedMessage(ms);
      if (msg !== this.blocked) this.version++;
      this.blocked = msg;
      return Promise.resolve(this.rows());
    }
    if (this.blocked) this.version++;
    this.blocked = '';
    const keys = this.staleKeys();
    if (!keys.length) return Promise.resolve(this.rows());
    this.version++;
    this.loading = this._load(keys).finally(() => {
      this.loading = null;
      this.version++;
    });
    return this.loading;
  }

  async _load(keys) {
    const api = this.player.api;
    const meId = () => (this.player._me && this.player._me.id) || null;
    const get = (path, query) => api('GET', path, { query });
    const want = (k) => keys.includes(k);
    const jobs = {
      recent: want('recent') ? get('/me/player/recently-played', { limit: 50 }) : null,
      top: want('top') ? get('/me/top/tracks', { time_range: 'short_term', limit: ROW_MAX }) : null,
      playlists: want('playlists') ? get('/me/playlists', { limit: ROW_MAX }) : null,
      albums: want('albums') ? get('/me/albums', { limit: ROW_MAX }) : null,
    };
    const shape = {
      top: (j) => topTracksRow(j),
      albums: (j) => albumsRow(j),
      playlists: (j) => playlistsRow(j, meId()),
    };
    const settled = await Promise.all(
      Object.entries(jobs).map(([k, p]) => (p ? p.then((v) => [k, { ok: true, v }], (e) => [k, { ok: false, e }]) : [k, null])),
    );
    const at = this.now();
    // Playlists first: the recent row names playlist contexts from them.
    for (const [k, r] of settled.filter(([k]) => k !== 'recent').concat(settled.filter(([k]) => k === 'recent'))) {
      if (!r) continue;
      if (r.ok) {
        let items;
        if (k === 'recent') {
          const pl = this.cache.get('playlists');
          const byUri = new Map(((pl && pl.items) || []).map((p) => [p.uri, p]));
          items = recentRow(r.v, byUri);
        } else items = shape[k](r.v);
        this.cache.set(k, { at, state: 'ok', items, error: '' });
      } else if (isScopeError(r.e)) {
        this.cache.set(k, { at, state: 'scope', items: [], error: '' });
      } else {
        const old = this.cache.get(k);
        // Keep showing older data of this row; it is retried on the next open.
        if (old && old.state === 'ok') this.cache.set(k, { ...old, at: -Infinity });
        else this.cache.set(k, { at: -Infinity, state: 'error', items: [], error: friendlyError(r.e) });
        if (r.e && r.e.status === 429) this.blocked = blockedMessage(this.player.blockedMs || r.e.retryAfterMs);
      }
    }
    return this.rows();
  }
}
