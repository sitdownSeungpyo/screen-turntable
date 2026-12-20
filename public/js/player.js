// Player abstraction: playback state model + local progress interpolation,
// optimistic updates, throttled seek/volume, budgeted polling (lib/schedule.js),
// rate-limit gate, device fallback, search / save / add-to-playlist.
//
// SpotifyPlayer talks to the Web API through an injected `api` function.
// DemoPlayer (demo.js) subclasses it with a fake in-memory API, so every UI
// code path (optimism, re-poll, throttling, device fallback) is shared.

import { Emitter, clamp, createThrottle } from './lib/util.js';
import {
  normalizePlayback, normalizePlaylist, playlistEntryItem, toSleeve, normalizeItem, pickDevice, isLocalUri, normalizeSearch,
} from './lib/normalize.js';
import { ApiError } from './spotify.js';
import { POLL, nextPollDelay } from './lib/schedule.js';
import { MPRIS, decideMpris, mprisTrack } from './lib/mpris.js';

const HOLD_MS = 1600; // keep optimistic values while Spotify catches up
const THROTTLE_MS = 350; // seek / volume: at most one request per this
const SEARCH_CACHE_MAX = 30;

function emptyState() {
  return { active: false, isPlaying: false, progressMs: 0, stampedAt: 0, track: null, device: null, contextUri: null };
}

/** 403 "Restriction violated" (already paused, no previous track, ...): harmless. */
export function isRestriction(e) {
  return !!e && e.status === 403 && e.reason !== 'PREMIUM_REQUIRED' && /restriction/i.test(e.message || '');
}

/** The token lacks a scope this call needs (features added after the user logged in). */
export function isScopeError(e) {
  return !!e && (e.status === 403 || e.status === 401) && /scope|permission/i.test(e.message || '');
}

/** "약 N분" for a rate-limit block (rounded up). */
export function blockedMessage(ms) {
  const min = Math.max(1, Math.ceil((ms || 0) / 60000));
  return `Spotify 요청 한도에 걸렸어요. 약 ${min}분 뒤에 다시 돼요`;
}

/** Korean user-facing message for an API error. */
export function friendlyError(e) {
  if (!e) return '알 수 없는 오류가 발생했어요.';
  if (e.status === 429) return blockedMessage(e.retryAfterMs);
  if (e.reason === 'NO_DEVICE') return 'Spotify 앱을 열어 주세요';
  switch (e.status) {
    case 0:
      return '네트워크 연결을 확인해 주세요.';
    case 401:
      return '로그인이 만료되었어요. 다시 로그인해 주세요.';
    case 403:
      if (/restrict/i.test(e.message || '') && e.reason !== 'PREMIUM_REQUIRED') return '지금은 이 동작을 할 수 없어요.';
      return 'Spotify Premium 계정이 필요하거나 권한이 없어요.';
    case 404:
      return 'Spotify 앱을 열어 주세요';
    default:
      return `요청에 실패했어요 (${e.status}).`;
  }
}

export class SpotifyPlayer extends Emitter {
  /**
   * api: (method, path, opts) -> Promise, with api.gate (RateGate).
   * hasScope(scope) -> false only when the stored token is known to lack it.
   */
  constructor(api, { kind = 'spotify', hasScope = () => true } = {}) {
    super();
    this.api = api;
    this.gate = api.gate || null;
    this.kind = kind;
    this.hasScope = hasScope;
    this.state = emptyState();
    this.saved = { uri: null, value: null }; // current track in "좋아요": true / false / null (unknown)
    this._savedBusy = false;
    this._running = false;
    this._pollTimer = null;
    this._polling = false;
    this._quickAt = 0;
    this._night = false;
    this._endPolls = { id: null, n: 0 };
    this._lastHintAt = 0;
    this._hold = { playUntil: 0, isPlaying: false, seekUntil: 0, volUntil: 0 };
    this._me = null;
    this._inflight = 0; // user commands waiting for Spotify
    this._mprisPrev = undefined; // last MPRIS event seen (undefined until the first one)
    this._mprisPollAt = 0; // Date.now() of the last MPRIS-triggered poll (planned)
    this._mprisGrace = null; // {until, oldUri, oldPlaying}: the state shown before the last MPRIS change
    this._cache = new Map(); // library lists, POLL.LIBRARY_CACHE_MS
    this._searchCache = new Map(); // query -> {at, res}, POLL.SEARCH_CACHE_MS
    this._onVis = () => {
      if (document.hidden) clearTimeout(this._pollTimer);
      else this._schedulePoll(0);
    };
    this._seekT = createThrottle((ms) => this._sendSeek(ms), THROTTLE_MS);
    this._volT = createThrottle((v) => this._sendVolume(v), THROTTLE_MS);
  }

  get blockedMs() {
    return this.gate ? this.gate.remaining() : 0;
  }

  // ---- state -------------------------------------------------------------

  get track() {
    return this.state.track;
  }
  get isPlaying() {
    return this.state.isPlaying;
  }
  get durationMs() {
    return (this.state.track && this.state.track.durationMs) || 0;
  }

  /** Interpolated progress (ms) at performance.now()-based time `now`. */
  progressAt(now = performance.now()) {
    const s = this.state;
    if (!s.track) return 0;
    const p = s.progressMs + (s.isPlaying ? now - s.stampedAt : 0);
    return clamp(p, 0, s.track.durationMs || 0);
  }

  _stamp(progressMs) {
    this.state.progressMs = progressMs;
    this.state.stampedAt = performance.now();
  }

  _applyPoll(snap) {
    const now = performance.now();
    const s = this.state;
    const g = this._mprisGrace;
    this._mprisGrace = null;
    if (g && now < g.until && (snap.track ? snap.track.uri : null) === g.oldUri && snap.isPlaying === g.oldPlaying) {
      this._confirmMpris(); // the Web API has not caught up with the desktop app yet: keep its state, look once more
      return;
    }
    const wasPlaying = s.isPlaying;
    const localBefore = this.progressAt(now);
    const prevId = s.track ? s.track.id : null;
    const nextId = snap.track ? snap.track.id : null;
    const changed = prevId !== nextId;
    // The first poll after an MPRIS-shown track brings the full details (year, album id).
    const enriched = !changed && !!(s.track && s.track.fromMpris && snap.track);
    s.active = snap.active;
    s.track = snap.track;
    s.contextUri = snap.contextUri;
    if (changed) {
      this._hold.seekUntil = 0;
      this._hold.playUntil = 0;
    }
    s.isPlaying = now < this._hold.playUntil ? this._hold.isPlaying : snap.isPlaying;
    if (snap.progressMs === null) {
      // Unknown progress: keep interpolating; only a new track starts at 0.
      if (changed) this._stamp(0);
      else if (wasPlaying !== s.isPlaying) this._stamp(localBefore);
    } else if (changed || now >= this._hold.seekUntil) {
      const local = this.progressAt(now);
      // Ignore tiny disagreements so the tonearm does not jitter.
      if (changed || Math.abs(local - snap.progressMs) > 300 || !s.isPlaying) this._stamp(snap.progressMs);
    }
    if (snap.device) {
      const keepVol = now < this._hold.volUntil && s.device ? s.device.volume : null;
      s.device = snap.device;
      if (keepVol !== null) s.device.volume = keepVol;
    } else if (!snap.active) {
      s.device = null;
    }
    if (changed) {
      this._cache.delete('queue');
      this.emit('track', s.track);
      this.emit('saved', this.saved);
    } else if (enriched) {
      this.emit('track', s.track);
    }
    this.emit('state', s);
  }

  /**
   * MPRIS event from the Spotify desktop app (helper WebSocket): show a track / play-state change at once,
   * then confirm with one poll. Ignored while a user command is in flight or held (lib/mpris.js).
   */
  applyMpris(ev) {
    const prev = this._mprisPrev;
    this._mprisPrev = ev;
    if (!this._running) return;
    const s = this.state;
    const now = performance.now();
    const busy = this._inflight > 0 || now < this._hold.playUntil || now < this._hold.seekUntil;
    const d = decideMpris({ ev, prev, shown: { trackUri: s.track ? s.track.uri : null, isPlaying: s.isPlaying }, busy });
    if (d.confirm) this._mprisGrace = { until: now + MPRIS.GRACE_MS, oldUri: s.track ? s.track.uri : null, oldPlaying: s.isPlaying };
    if (d.track) {
      s.track = mprisTrack(ev, s.track);
      s.active = true;
      s.isPlaying = d.playing;
      this._stamp(0);
      this._cache.delete('queue');
      this.emit('track', s.track);
      this.emit('saved', this.saved);
    } else if (d.playing !== null) {
      this._stamp(this.progressAt(now));
      s.isPlaying = d.playing;
    }
    if (d.track || d.playing !== null) this.emit('state', s);
    if (d.confirm) this._confirmMpris();
  }

  /** One coalesced confirming poll after an MPRIS change: ~700 ms later, at most one per 3 s, none while blocked. */
  _confirmMpris() {
    if (this.blockedMs > 0) return;
    const now = Date.now();
    const at = Math.max(now + MPRIS.CONFIRM_MS, this._mprisPollAt + MPRIS.MIN_GAP_MS);
    if (this._quickAt > now && this._quickAt <= at) return; // a re-poll is already coming sooner
    this._mprisPollAt = at;
    this._repoll(at - now);
  }

  // ---- polling -----------------------------------------------------------

  start() {
    if (this._running) return;
    this._running = true;
    document.addEventListener('visibilitychange', this._onVis);
    this._schedulePoll(0);
  }

  stop() {
    this._running = false;
    clearTimeout(this._pollTimer);
    document.removeEventListener('visibilitychange', this._onVis);
  }

  /** Night mode (dimmed, nothing playing): slowest polling. */
  setNight(on) {
    this._night = !!on;
  }

  /** Helper audio went silent <-> sound (debounced by the caller): look once, at most every 5 s. */
  hint() {
    const now = Date.now();
    if (!this._running || now - this._lastHintAt < POLL.AUDIO_MIN_GAP_MS || this.blockedMs > 0) return;
    this._lastHintAt = now;
    this._repoll(0);
  }

  /** ms to the predicted end of the playing track, or null when no (more) end poll is wanted for it. */
  _remainingForEndPoll() {
    const t = this.state.track;
    if (!t || !this.state.isPlaying || !t.durationMs) return null;
    if (this._endPolls.id === t.id && this._endPolls.n >= POLL.END_POLLS_PER_TRACK) return null;
    return Math.max(0, t.durationMs - this.progressAt());
  }

  _nextDelay(error) {
    return nextPollDelay({
      hidden: document.hidden,
      blockedMs: this.blockedMs,
      night: this._night,
      active: this.state.active,
      playing: this.state.isPlaying,
      remainingMs: this._remainingForEndPoll(),
      error,
    });
  }

  _schedulePoll(ms) {
    clearTimeout(this._pollTimer);
    if (!this._running || document.hidden || ms === null) return;
    this._pollTimer = setTimeout(() => this._poll(), Math.max(0, ms));
  }

  /** One re-poll after ms; several calls inside that window coalesce into one. */
  _repoll(ms = POLL.COMMAND_REPOLL_MS) {
    if (this.blockedMs > 0) return; // the scheduled poll already waits for the block to end
    this._quickAt = Date.now() + ms;
    if (!this._polling) this._schedulePoll(ms);
  }

  async _poll() {
    if (this._polling) return;
    this._polling = true;
    let error = null;
    try {
      // A poll at (or past) the predicted track end counts as that track's end poll.
      const t = this.state.track;
      const left = this._remainingForEndPoll();
      if (t && left !== null && left <= POLL.END_SLACK_MS) {
        if (this._endPolls.id !== t.id) this._endPolls = { id: t.id, n: 0 };
        this._endPolls.n++;
      }
      const json = await this.api('GET', '/me/player', { query: { additional_types: 'episode' } });
      this._applyPoll(normalizePlayback(json));
      this.emit('online', true);
      this._ensureSaved();
    } catch (e) {
      if (e.status === 0) error = 'network';
      else if (e.status !== 429) error = 'other';
      this.emit('pollError', e);
    } finally {
      // Always reschedule, whatever happened above, so polling can never wedge.
      this._polling = false;
      let next = this._nextDelay(error);
      const quick = this._quickAt - Date.now();
      if (next !== null && this.blockedMs <= 0 && quick > 0 && quick < next) next = quick;
      this._quickAt = 0;
      this._schedulePoll(next);
    }
  }

  // ---- commands ----------------------------------------------------------

  _report(e) {
    this.emit('error', friendlyError(e));
  }

  /** While rate-limited nothing is sent: tell the user and return true. */
  _blockedNow() {
    const ms = this.blockedMs;
    if (ms <= 0) return false;
    this.emit('error', blockedMessage(ms));
    return true;
  }

  /** Errors of the newer features: a missing scope asks for a new login instead of a generic message. */
  _reportFeature(e) {
    if (isScopeError(e)) this.emit('scope');
    else if (!isRestriction(e)) this._report(e);
  }

  /** Cached library read (POLL.LIBRARY_CACHE_MS). */
  async _cached(key, fn) {
    const hit = this._cache.get(key);
    if (hit && Date.now() - hit.at < POLL.LIBRARY_CACHE_MS) return hit.value;
    const value = await fn();
    this._cache.set(key, { at: Date.now(), value });
    return value;
  }

  async _findDevice() {
    const json = await this.api('GET', '/me/player/devices');
    return pickDevice(json && json.devices);
  }

  /**
   * Run fn(deviceId|null); on 404 "no active device" pick the preferred device.
   * mode 'resume': transfer with play:true. mode 'play': retry fn(id) (the play
   * endpoint accepts device_id). Otherwise transfer with play:false, then retry
   * fn(null) (seek/pause/next/previous do not reliably wake a device by id).
   */
  async _withDevice(fn, mode = '') {
    try {
      return await fn(null);
    } catch (e) {
      if (e.status !== 404) throw e;
      const dev = await this._findDevice();
      if (!dev) throw new ApiError(404, 'NO_DEVICE', 'Spotify 앱을 열어 주세요');
      if (mode === 'resume') return this.api('PUT', '/me/player', { body: { device_ids: [dev.id], play: true } });
      if (mode === 'play') return fn(dev.id);
      await this.api('PUT', '/me/player', { body: { device_ids: [dev.id], play: false } });
      return fn(null);
    }
  }

  async _command(fn, { optimistic, mode = '' } = {}) {
    if (this._blockedNow()) return false;
    if (optimistic) {
      optimistic();
      this.emit('state', this.state);
    }
    this._inflight++;
    this._mprisGrace = null;
    try {
      await this._withDevice(fn, mode);
      this._repoll();
      return true;
    } catch (e) {
      // Drop optimistic holds so the next poll shows the real state.
      this._hold.playUntil = 0;
      this._hold.seekUntil = 0;
      if (!isRestriction(e)) this._report(e);
      this._repoll();
      return false;
    } finally {
      this._inflight--;
    }
  }

  _holdPlaying(v) {
    this._hold.isPlaying = v;
    this._hold.playUntil = performance.now() + HOLD_MS;
  }

  play() {
    return this._command(
      (dev) => this.api('PUT', '/me/player/play', { query: { device_id: dev || undefined } }),
      {
        mode: 'resume',
        optimistic: () => {
          if (!this.state.track) return;
          this._stamp(this.progressAt());
          this.state.isPlaying = true;
          this._holdPlaying(true);
        },
      },
    );
  }

  pause() {
    return this._command((dev) => this.api('PUT', '/me/player/pause', { query: { device_id: dev || undefined } }), {
      optimistic: () => {
        this._stamp(this.progressAt());
        this.state.isPlaying = false;
        this._holdPlaying(false);
      },
    });
  }

  togglePlay() {
    return this.state.isPlaying ? this.pause() : this.play();
  }

  /** Throttled seek (<= 1 request / 350 ms, the final value is always sent). */
  seek(ms) {
    if (!this.state.track || this._blockedNow()) return;
    const pos = Math.round(clamp(ms, 0, Math.max(0, this.durationMs - 500)));
    this._endPolls.n = 0;
    this._stamp(pos);
    this._hold.seekUntil = performance.now() + HOLD_MS;
    this.emit('state', this.state);
    this._seekT(pos);
  }

  flushSeek() {
    this._seekT.flush();
  }

  /** Move the shown position only (record turned by hand while a hold keeps it paused); nothing is sent. */
  scrub(ms) {
    if (!this.state.track) return;
    this._stamp(Math.round(clamp(ms, 0, Math.max(0, this.durationMs - 500))));
    this._hold.seekUntil = performance.now() + HOLD_MS;
    this.emit('state', this.state);
  }

  async _sendSeek(pos) {
    this._hold.seekUntil = performance.now() + HOLD_MS;
    try {
      await this._withDevice((dev) => this.api('PUT', '/me/player/seek', { query: { position_ms: pos, device_id: dev || undefined } }));
      this._repoll();
    } catch (e) {
      this._hold.seekUntil = 0;
      if (!isRestriction(e)) this._report(e);
      this._repoll();
    }
  }

  /** Resume at a position in one request (tonearm dropped onto a paused record). */
  seekAndPlay(ms) {
    if (!this.state.track) return this.play();
    if (this._blockedNow()) return Promise.resolve(false);
    this._seekT.cancel();
    this._endPolls.n = 0;
    const pos = Math.round(clamp(ms, 0, Math.max(0, this.durationMs - 500)));
    this._hold.seekUntil = performance.now() + HOLD_MS;
    return this._command(
      (dev) => this.api('PUT', '/me/player/play', { query: { device_id: dev || undefined }, body: { position_ms: pos } }),
      {
        mode: 'play',
        optimistic: () => {
          this._stamp(pos);
          this.state.isPlaying = true;
          this._holdPlaying(true);
        },
      },
    );
  }

  next() {
    return this._command((dev) => this.api('POST', '/me/player/next', { query: { device_id: dev || undefined } }));
  }

  previous() {
    return this._command((dev) => this.api('POST', '/me/player/previous', { query: { device_id: dev || undefined } }));
  }

  get volume() {
    const d = this.state.device;
    return d && d.volume !== null ? d.volume : null;
  }

  get supportsVolume() {
    const d = this.state.device;
    return !!(d && d.supportsVolume && d.volume !== null);
  }

  setVolume(pct) {
    const d = this.state.device;
    if (!d) return;
    const v = Math.round(clamp(pct, 0, 100));
    if (d.volume === v || this._blockedNow()) return;
    d.volume = v;
    this._hold.volUntil = performance.now() + HOLD_MS;
    this.emit('state', this.state);
    this._volT(v);
  }

  async _sendVolume(v) {
    this._hold.volUntil = performance.now() + HOLD_MS;
    try {
      await this.api('PUT', '/me/player/volume', { query: { volume_percent: v } });
    } catch (e) {
      this._report(e);
    }
  }

  _playBody(body) {
    return this._command(
      (dev) => this.api('PUT', '/me/player/play', { query: { device_id: dev || undefined }, body }),
      {
        mode: 'play',
        optimistic: () => {
          this.state.isPlaying = true;
          this._holdPlaying(true);
        },
      },
    );
  }

  /** Play a list of track/episode URIs (first one starts). Local files are skipped. */
  playUris(uris) {
    const list = uris.filter((u) => u && !isLocalUri(u)).slice(0, 50);
    if (!list.length) {
      this.emit('error', '이 곡은 재생할 수 없어요 (로컬 파일).');
      return Promise.resolve(false);
    }
    return this._playBody({ uris: list });
  }

  /** Play a context (playlist/album), optionally starting at a track URI. */
  playContext(contextUri, offsetUri) {
    const body = { context_uri: contextUri };
    if (offsetUri) body.offset = { uri: offsetUri };
    return this._playBody(body);
  }

  // ---- library -----------------------------------------------------------

  async me() {
    if (!this._me) this._me = await this.api('GET', '/me');
    return this._me;
  }

  /** [currently playing, ...queue] as sleeves. */
  getQueue() {
    return this._cached('queue', () => this._getQueue());
  }

  async _getQueue() {
    const json = await this.api('GET', '/me/player/queue');
    const items = [];
    if (json && json.currently_playing) {
      const s = toSleeve(normalizeItem(json.currently_playing));
      if (s && !s.track.isLocal && !isLocalUri(s.uri)) {
        s.current = true;
        items.push(s);
      }
    }
    for (const q of (json && json.queue) || []) {
      const s = toSleeve(normalizeItem(q));
      if (s && !s.track.isLocal && !isLocalUri(s.uri)) items.push(s);
    }
    return { items, next: null };
  }

  getPlaylists(offset = 0) {
    return this._cached(`playlists:${offset}`, () => this._getPlaylists(offset));
  }

  async _getPlaylists(offset) {
    const limit = 20;
    const [me, json] = await Promise.all([this.me().catch(() => null), this.api('GET', '/me/playlists', { query: { limit, offset } })]);
    const meId = me && me.id;
    const items = ((json && json.items) || []).map((p) => normalizePlaylist(p, meId)).filter(Boolean);
    return { items, next: json && json.next ? offset + limit : null, total: (json && json.total) || items.length };
  }

  /** Track list of an own playlist. Throws ApiError reason NOT_OWN when not readable. */
  async getPlaylistTracks(playlist, offset = 0) {
    const limit = 50;
    let json;
    try {
      json = await this.api('GET', `/playlists/${encodeURIComponent(playlist.id)}/items`, {
        query: { limit, offset, additional_types: 'track,episode' },
      });
    } catch (e) {
      if (e.status === 403 || e.status === 404) throw new ApiError(e.status, 'NOT_OWN', '트랙 목록을 볼 수 없는 플레이리스트예요');
      throw e;
    }
    // Not-own (e.g. collaborative) playlists can answer 200 without an items array.
    if (!json || !Array.isArray(json.items)) throw new ApiError(403, 'NOT_OWN', '트랙 목록을 볼 수 없는 플레이리스트예요');
    const items = json.items
      .map((entry) => toSleeve(normalizeItem(playlistEntryItem(entry))))
      .filter((s) => s && !s.track.isLocal);
    return { items, next: json && json.next ? offset + limit : null, total: (json && json.total) || items.length };
  }

  getLiked(offset = 0) {
    return this._cached(`liked:${offset}`, () => this._getLiked(offset));
  }

  async _getLiked(offset) {
    const limit = 50;
    const json = await this.api('GET', '/me/tracks', { query: { limit, offset } });
    const items = ((json && json.items) || []).map((e) => toSleeve(normalizeItem(e && (e.track || e.item)))).filter(Boolean);
    return { items, next: json && json.next ? offset + limit : null, total: (json && json.total) || items.length };
  }

  getRecent() {
    return this._cached('recent', () => this._getRecent());
  }

  async _getRecent() {
    const json = await this.api('GET', '/me/player/recently-played', { query: { limit: 40 } });
    const seen = new Set();
    const items = [];
    for (const e of (json && json.items) || []) {
      const s = toSleeve(normalizeItem(e && (e.track || e.item)));
      if (s && !seen.has(s.uri)) {
        seen.add(s.uri);
        items.push(s);
      }
    }
    return { items, next: null };
  }

  /** The user's own playlists (first 60, via the cached /me/playlists pages). */
  async ownPlaylists() {
    const out = [];
    let offset = 0;
    for (let page = 0; page < 3 && offset !== null; page++) {
      const res = await this.getPlaylists(offset);
      out.push(...res.items.filter((p) => p.own));
      offset = res.next;
    }
    return out;
  }

  _invalidate(prefix) {
    for (const k of this._cache.keys()) if (k.startsWith(prefix)) this._cache.delete(k);
  }

  // ---- search / queue / save / add to playlist ---------------------------------

  /**
   * One request per query (type=track,album,artist,playlist&limit=10), cached 5 min.
   * -> {track:[], album:[], artist:[], playlist:[]} sleeves. ApiError reason ABORTED when `signal` aborts.
   */
  async search(q, signal) {
    const query = String(q || '').trim().slice(0, 250);
    const key = query.toLowerCase();
    const hit = this._searchCache.get(key);
    if (hit && Date.now() - hit.at < POLL.SEARCH_CACHE_MS) return hit.res;
    const json = await this.api('GET', '/search', { query: { q: query, type: 'track,album,artist,playlist', limit: 10 }, signal });
    const res = normalizeSearch(json, this._me && this._me.id);
    this._searchCache.delete(key);
    this._searchCache.set(key, { at: Date.now(), res });
    while (this._searchCache.size > SEARCH_CACHE_MAX) this._searchCache.delete(this._searchCache.keys().next().value);
    return res;
  }

  /** Add a track/episode URI to the playback queue. */
  async addToQueue(uri) {
    if (!uri || isLocalUri(uri) || this._blockedNow()) return false;
    try {
      await this._withDevice((dev) => this.api('POST', '/me/player/queue', { query: { uri, device_id: dev || undefined } }), 'play');
      this._cache.delete('queue');
      this.emit('info', '대기열에 추가했어요');
      return true;
    } catch (e) {
      if (!isRestriction(e)) this._report(e);
      return false;
    }
  }

  /** Saveable URI of the current item (track or episode, not local), or null. */
  _currentUri() {
    const t = this.state.track;
    return t && t.uri && !t.isLocal && !isLocalUri(t.uri) ? t.uri : null;
  }

  /** Is the current track saved? true / false / null (unknown). */
  get isSaved() {
    const uri = this._currentUri();
    return uri && this.saved.uri === uri ? this.saved.value : null;
  }

  /** Look up "좋아요" once per track (after a successful poll; skipped while rate-limited). */
  _ensureSaved() {
    const uri = this._currentUri();
    if (!uri || this.saved.uri === uri || this._savedBusy || this.blockedMs > 0) return;
    this.saved = { uri, value: null };
    this._savedBusy = true;
    this.api('GET', '/me/library/contains', { query: { uris: uri } })
      .then((json) => {
        if (this.saved.uri === uri && Array.isArray(json)) this.saved.value = !!json[0];
      })
      .catch((e) => {
        if (e.status === 429 && this.saved.uri === uri) this.saved.uri = null; // try again after the block
      })
      .finally(() => {
        this._savedBusy = false;
        this.emit('saved', this.saved);
      });
  }

  /** Toggle "좋아요" for the current track (optimistic). */
  async toggleSaved() {
    const uri = this._currentUri();
    if (!uri) {
      this.emit('error', '저장할 곡이 없어요');
      return false;
    }
    if (this._blockedNow()) return false;
    if (!this.hasScope('user-library-modify')) {
      this.emit('scope');
      return false;
    }
    const was = this.isSaved;
    const want = !was;
    this.saved = { uri, value: want };
    this.emit('saved', this.saved);
    try {
      await this.api(want ? 'PUT' : 'DELETE', '/me/library', { query: { uris: uri } });
      this._invalidate('liked:');
      this.emit('info', want ? '좋아요에 저장했어요' : '좋아요에서 뺐어요');
      return true;
    } catch (e) {
      if (this.saved.uri === uri) this.saved.value = was;
      this.emit('saved', this.saved);
      this._reportFeature(e);
      return false;
    }
  }

  /** Add the current track to one of the user's playlists. */
  async addCurrentToPlaylist(pl) {
    const uri = this._currentUri();
    if (!uri) {
      this.emit('error', '추가할 곡이 없어요');
      return false;
    }
    if (this._blockedNow()) return false;
    if (!this.hasScope('playlist-modify-private') || !this.hasScope('playlist-modify-public')) {
      this.emit('scope');
      return false;
    }
    try {
      await this.api('POST', `/playlists/${encodeURIComponent(pl.id)}/items`, { body: { uris: [uri] } });
      this._invalidate('playlists:');
      this.emit('info', `‘${pl.name}’에 추가했어요`);
      return true;
    } catch (e) {
      this._reportFeature(e);
      return false;
    }
  }
}
