// Same-origin proxy for Spotify cover art (lets the frontend read pixels from <canvas>).

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 8000;
const MAX_REDIRECTS = 3;
const CACHE_ENTRIES = 64;
const RASTER_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const ALLOWED_SUFFIXES = ['.scdn.co', '.spotifycdn.com'];

/** Returns a URL object if `value` is an allowed https Spotify image URL, else null. */
export function validateImageUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== '443') return null;
  const host = url.hostname.toLowerCase();
  if (!ALLOWED_SUFFIXES.some((s) => host.endsWith(s))) return null;
  return url;
}

/** True for the raster image types the proxy relays (no SVG or other active image formats). */
export function isRasterType(type) {
  return RASTER_TYPES.has(type);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const cache = new Map(); // url -> { type, body }; Map order = LRU order

function cacheGet(key) {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

function cachePut(key, value) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value);
}

async function readLimited(body, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.byteLength;
    if (total > limit) throw new HttpError(502, 'upstream image too large');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function fetchImage(url) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let current = url;
  for (let hop = 0; ; hop++) {
    const res = await fetch(current, { redirect: 'manual', signal, headers: { accept: 'image/*' } });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      const location = res.headers.get('location');
      if (!location || hop >= MAX_REDIRECTS) throw new HttpError(502, 'too many or invalid redirects');
      const next = validateImageUrl(new URL(location, current).href);
      if (!next) throw new HttpError(502, 'redirect to disallowed host');
      current = next;
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new HttpError(502, `upstream status ${res.status}`);
    }
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!isRasterType(type)) {
      await res.body?.cancel();
      throw new HttpError(502, 'upstream is not a supported raster image');
    }
    const len = Number(res.headers.get('content-length'));
    if (len > MAX_BYTES) {
      await res.body?.cancel();
      throw new HttpError(502, 'upstream image too large');
    }
    const body = res.body ? await readLimited(res.body, MAX_BYTES) : Buffer.alloc(0);
    return { type, body };
  }
}

function sendError(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(message + '\n');
}

/** HTTP handler for GET /img?u=<encoded https url>. */
export async function handleImageProxy(req, res, searchParams) {
  const url = validateImageUrl(searchParams.get('u'));
  if (!url) return sendError(res, 400, 'bad or disallowed image url');
  const key = url.href;
  try {
    const img = cacheGet(key) || (await fetchImage(url));
    cachePut(key, img);
    res.writeHead(200, {
      'Content-Type': img.type,
      'Content-Length': img.body.length,
      'Cache-Control': 'max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    res.end(req.method === 'HEAD' ? undefined : img.body);
  } catch (err) {
    if (res.headersSent) return res.destroy();
    if (err instanceof HttpError) return sendError(res, err.status, err.message);
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return sendError(res, 504, 'upstream timeout');
    sendError(res, 502, 'upstream fetch failed');
  }
}
