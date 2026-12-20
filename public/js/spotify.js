// Spotify Web API client: auth header, timeout, one 401 refresh+retry, and a
// RateGate that honours Retry-After for EVERY request (polls and commands).
// Requests go through the helper's same-origin proxy (/sp/v1), which can read
// Retry-After and holds all calls locally during a block. Only if the helper is
// unreachable does the page talk to api.spotify.com directly (Retry-After is
// not readable there, so a conservative backoff is used).
// The returned `api(method, path, opts)` function is what SpotifyPlayer uses;
// demo.js provides a fake with the same signature (and its own RateGate).

import { Emitter } from './lib/util.js';

const PROXY = '/sp/v1';
const DIRECT = 'https://api.spotify.com/v1';
const TIMEOUT_MS = 12000; // the helper itself gives up on Spotify after 10 s
const PROXY_DOWN_MS = 60000; // after the helper failed to answer, go direct this long
const FALLBACK_BLOCK_S = [60, 120, 300, 900, 1800, 3600]; // no Retry-After (direct): grows per 429 in a row

export class ApiError extends Error {
  constructor(status, reason, message, retryAfterMs = 0) {
    super(message || reason || `HTTP ${status}`);
    this.status = status;
    this.reason = reason || '';
    this.retryAfterMs = retryAfterMs;
  }
}

export const RATE_LIMITED_MSG = '요청이 많아 잠시 쉬는 중';

/**
 * "Blocked until" after a 429. Every request checks it first; nothing is sent
 * while it runs. Emits 'change' (blockedUntil ms or 0).
 */
export class RateGate extends Emitter {
  constructor(now = () => Date.now()) {
    super();
    this.now = now;
    this.until = 0;
    this.strikes = 0;
  }

  remaining() {
    return Math.max(0, this.until - this.now());
  }

  get blocked() {
    return this.remaining() > 0;
  }

  /** Block for ms (a block never shrinks). */
  block(ms) {
    const until = this.now() + Math.max(0, ms);
    if (until <= this.until) return;
    this.until = until;
    this.emit('change', this.until);
  }

  /** Block until an absolute epoch ms (e.g. the helper's /api/spotify-status). */
  blockUntil(at) {
    if (Number.isFinite(at) && at > this.now()) this.block(at - this.now());
  }

  /** A 429: Retry-After seconds if known, else a growing conservative fallback. */
  note429(retryAfterSec) {
    this.strikes++;
    const sec = Number.isFinite(retryAfterSec) && retryAfterSec > 0
      ? retryAfterSec
      : FALLBACK_BLOCK_S[Math.min(this.strikes, FALLBACK_BLOCK_S.length) - 1];
    this.block(sec * 1000);
    return sec * 1000;
  }

  noteOk() {
    this.strikes = 0;
  }

  /** Throws the local 429 while blocked. */
  check() {
    const ms = this.remaining();
    if (ms > 0) throw new ApiError(429, 'RATE_LIMITED', RATE_LIMITED_MSG, ms);
  }

  /** Read the helper's block (page reload during a penalty). Best effort, ~2 s max. */
  async syncFromHelper() {
    try {
      const r = await fetch('/api/spotify-status', { cache: 'no-store', signal: AbortSignal.timeout(2000) });
      const j = await r.json();
      if (j && j.blockedUntil) this.blockUntil(Number(j.blockedUntil));
    } catch {
      // helper unreachable or old: nothing to sync
    }
  }
}

/**
 * getToken(force, staleToken) -> Promise<string>
 *   force: a 401 came back; staleToken: the token that request used (refresh
 *   only if it is still the stored one).
 * Returns api(method, path, {query, body, signal}) -> Promise<json|null>, with
 * api.gate = the RateGate.
 */
export function createSpotifyApi(getToken, { gate = new RateGate() } = {}) {
  let proxyDownUntil = 0;

  async function send(method, path, query, opts, staleToken) {
    let token;
    try {
      token = await getToken(!!staleToken, staleToken);
    } catch (e) {
      // Token endpoint unreachable / down is a network problem, not an expired login.
      if (e && (e.code === 'network' || /^http_5/.test(e.code || ''))) throw new ApiError(0, 'NETWORK', '네트워크 오류');
      throw new ApiError(401, 'AUTH', e && e.message);
    }
    const headers = { Authorization: `Bearer ${token}` };
    let body;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const viaProxy = Date.now() >= proxyDownUntil;
    const url = (viaProxy ? location.origin + PROXY : DIRECT) + path + query;
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    try {
      const res = await fetch(url, { method, headers, body, signal, cache: 'no-store' });
      return { res, token, viaProxy };
    } catch {
      if (opts.signal && opts.signal.aborted) throw new ApiError(0, 'ABORTED', 'aborted');
      // The helper serves this page; if it does not answer, fall back to Spotify directly for a while.
      if (viaProxy && !timeout.aborted) proxyDownUntil = Date.now() + PROXY_DOWN_MS;
      throw new ApiError(0, 'NETWORK', '네트워크 오류');
    }
  }

  async function api(method, path, opts = {}) {
    gate.check();
    if (!path.startsWith('/') || path.includes('..')) throw new ApiError(0, 'BAD_URL', 'unexpected path');
    let query = '';
    if (opts.query) {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(opts.query)) if (v !== undefined && v !== null) q.set(k, String(v));
      const s = q.toString();
      if (s) query = '?' + s;
    }
    let { res, token, viaProxy } = await send(method, path, query, opts, null);
    if (res.status === 401) {
      gate.check();
      ({ res, viaProxy } = await send(method, path, query, opts, token));
    }
    if (res.status === 429) {
      const ra = viaProxy ? parseFloat(res.headers.get('Retry-After') || '') : NaN;
      const ms = gate.note429(ra);
      throw new ApiError(429, 'RATE_LIMITED', RATE_LIMITED_MSG, ms);
    }
    gate.noteOk();
    if (res.status === 204 || res.status === 202) return null;
    let text;
    try {
      text = await res.text();
    } catch {
      throw new ApiError(0, 'NETWORK', '네트워크 오류');
    }
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!res.ok) {
      const err = data && data.error;
      const reason = (err && err.reason) || '';
      const msg = (err && (err.message || err)) || res.statusText;
      throw new ApiError(res.status, reason, typeof msg === 'string' ? msg : `HTTP ${res.status}`);
    }
    return data;
  }

  api.gate = gate;
  return api;
}

/** Image URL usable in <canvas> (same-origin through the helper proxy). */
export function proxied(url) {
  if (!url) return '';
  if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('/')) return url;
  return '/img?u=' + encodeURIComponent(url);
}
