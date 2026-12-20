// Same-origin proxy for the Spotify Web API: /sp/v1/<path>?<query> -> https://api.spotify.com/v1/<path>?<query>.
// Its job is rate-limit discipline for a 24/7 kiosk: the page can read Retry-After here (Spotify does not expose it
// cross-origin), and after any 429 the helper answers every proxied call itself with 429 + Retry-After until the
// penalty is over, so nothing can extend it. Authorization headers and tokens are never logged.

const PREFIX = '/sp/v1/';
// Test-only override (a local fake upstream); the default is the one fixed upstream host.
const UPSTREAM = new URL(process.env.LPV_SPOTIFY_API || 'https://api.spotify.com');
const TIMEOUT_MS = 10000;
const MAX_BODY = 64 * 1024;
const MAX_URL = 4096;
const MAX_RESPONSE = 4 * 1024 * 1024;
const DEFAULT_RETRY_S = 30; // a 429 without a usable Retry-After
const MAX_RETRY_S = 24 * 3600;
const METHODS = new Set(['GET', 'PUT', 'POST', 'DELETE']);
const SEGMENT = /^[A-Za-z0-9_-]+$/;
const BEARER = /^Bearer [A-Za-z0-9._~+/=-]{1,2048}$/;

/**
 * Upstream path + query ("/v1/me/player?x=1") for a raw request URL, or null. The path must start with /sp/v1/ and
 * consist of plain [A-Za-z0-9_-] segments (no dots, percent-escapes, empty segments or backslashes), so it can only
 * name an API path on the fixed upstream host.
 */
export function upstreamPath(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > MAX_URL || !rawUrl.startsWith(PREFIX)) return null;
  const q = rawUrl.indexOf('?');
  const pathPart = q === -1 ? rawUrl : rawUrl.slice(0, q);
  const query = q === -1 ? '' : rawUrl.slice(q);
  const segments = pathPart.slice(PREFIX.length).split('/');
  if (!segments.length || !segments.every((s) => SEGMENT.test(s))) return null;
  if (query.includes('#') || /[\s\\]/.test(query)) return null;
  return `/v1/${segments.join('/')}${query}`;
}

/** Retry-After (delta seconds or HTTP date) -> seconds (>= 1), or null when absent/unusable. */
export function parseRetryAfter(value, now = Date.now()) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(text)) return Math.max(1, Math.ceil(Number(text)));
  const at = /[A-Za-z]/.test(text) ? Date.parse(text) : NaN; // an HTTP date names its weekday/month
  if (Number.isFinite(at)) return Math.max(1, Math.ceil((at - now) / 1000));
  return null;
}

/**
 * Global block after a 429. Pure: (previous blockedUntil, upstream status, Retry-After header, now) -> blockedUntil.
 * A 429 blocks for exactly Retry-After seconds (capped at 24 h, 30 s when missing); a block never shrinks.
 */
export function nextBlockedUntil(prev, status, retryAfter, now = Date.now()) {
  if (status !== 429) return prev;
  const sec = Math.min(MAX_RETRY_S, parseRetryAfter(retryAfter, now) ?? DEFAULT_RETRY_S);
  return Math.max(prev || 0, now + sec * 1000);
}

/** Seconds to put in a local Retry-After while blocked (>= 1). */
export function retryAfterSeconds(blockedUntil, now = Date.now()) {
  return Math.max(1, Math.ceil((blockedUntil - now) / 1000));
}

let blockedUntil = 0;

/** {"blockedUntil": epoch ms | null} for GET /api/spotify-status. */
export function spotifyStatus(now = Date.now()) {
  return { blockedUntil: blockedUntil > now ? blockedUntil : null };
}

function reply(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const empty = status === 204 || status === 304;
  res.writeHead(status, { ...(empty ? {} : { 'Content-Length': buf.length }), 'Cache-Control': 'no-store', ...headers });
  res.end(empty ? undefined : buf);
}

function replyError(res, status, message, headers = {}) {
  reply(res, status, JSON.stringify({ error: { status, message } }), { 'Content-Type': 'application/json; charset=utf-8', ...headers });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readLimited(body) {
  const chunks = [];
  let total = 0;
  if (!body) return Buffer.alloc(0);
  for await (const chunk of body) {
    total += chunk.byteLength;
    if (total > MAX_RESPONSE) throw new Error('upstream response too large');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Handle a /sp/v1/... request. `originOk(origin)` is the helper's Origin allowlist; Host was checked by the caller.
 * Non-GET needs an allowed Origin; a GET that carries an Origin must carry an allowed one.
 */
export async function handleSpotifyProxy(req, res, originOk) {
  const origin = req.headers.origin;
  if (req.method !== 'GET' ? !originOk(origin) : origin !== undefined && !originOk(origin)) {
    return replyError(res, 403, 'forbidden');
  }
  if (!METHODS.has(req.method)) return replyError(res, 405, 'method not allowed', { Allow: 'GET, PUT, POST, DELETE' });
  const target = upstreamPath(req.url);
  if (!target) return replyError(res, 400, 'bad path');
  const auth = req.headers.authorization;
  if (typeof auth !== 'string' || !BEARER.test(auth)) return replyError(res, 401, 'missing bearer token');

  const now = Date.now();
  if (blockedUntil > now) {
    // Local answer: Spotify is not contacted while the penalty runs.
    req.resume();
    return replyError(res, 429, 'rate limited (helper holds requests until Retry-After)', {
      'Retry-After': String(retryAfterSeconds(blockedUntil, now)),
    });
  }

  let body;
  if (req.method !== 'GET') {
    if (Number(req.headers['content-length']) > MAX_BODY) return replyError(res, 413, 'too large', { Connection: 'close' });
    try {
      body = await readBody(req);
    } catch (err) {
      if (err.status === 413) return replyError(res, 413, 'too large', { Connection: 'close' });
      return;
    }
    if (body.length) {
      const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (type !== 'application/json') return replyError(res, 415, 'expected application/json');
    } else body = undefined;
  }

  const url = new URL(target, UPSTREAM);
  if (url.origin !== UPSTREAM.origin) return replyError(res, 400, 'bad path');
  const headers = { Authorization: auth, Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  let up;
  let data;
  try {
    up = await fetch(url, { method: req.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    data = await readLimited(up.body);
  } catch (err) {
    const timeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return replyError(res, timeout ? 504 : 502, timeout ? 'upstream timeout' : 'upstream unreachable');
  }
  const out = {};
  const type = up.headers.get('content-type');
  if (type) out['Content-Type'] = type;
  if (up.status === 429) {
    blockedUntil = nextBlockedUntil(blockedUntil, 429, up.headers.get('retry-after'), Date.now());
    out['Retry-After'] = String(retryAfterSeconds(blockedUntil));
    console.log(`[spotify] 429 from upstream: holding all requests for ${out['Retry-After']} s`);
  }
  reply(res, up.status, data, out);
}
