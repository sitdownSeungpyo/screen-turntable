// LP Turntable helper: static frontend, Spotify image proxy, live audio analysis over WebSocket.
// Contract: docs/PROTOCOL.md. Binds 127.0.0.1 only.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { Analyzer } from './analysis.js';
import { Capture, SAMPLE_RATE, CHANNELS } from './audio.js';
import { handleImageProxy } from './imgproxy.js';
import { isAllowedHost, isAllowedOrigin, isAllowedFetch } from './hostcheck.js';
import { getWindowState, setFullscreen } from './window.js';
import { handleSpotifyProxy, spotifyStatus } from './spotifyproxy.js';
import { startMprisServer, defaultMprisSock, absentEvent } from './mpris.js';

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 8765;
const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, '..', 'package.json'), 'utf8')).version || 'unknown';
  } catch {
    return 'unknown';
  }
})();
const STOP_DELAY_MS = 5000; // keep capturing this long after the last client leaves
// pw-record delivers one graph quantum per chunk (2048 samples ~ 43 ms on Bluetooth), i.e. bursts of
// 2-3 frames. Frames are re-emitted at their own `t` + PACE_MS so clients receive a steady ~60 fps.
const PACE_MS = Number(process.env.LPV_PACE_MS ?? 50);
// LPV_CAPTURE=0 serves the page without touching the audio graph (no pw-record), e.g. to rule the capture out.
const CAPTURE_ENABLED = process.env.LPV_CAPTURE !== '0';
const GAP_FILL_MS = 150; // no PCM for this long (sink suspended/paused) => feed silence
const MAX_WS_BUFFER = 1 << 20;
const MAX_POST_BYTES = 1024;
// Unix socket the MPRIS bridge (server/mpris-bridge.py, lp-turntable-mpris.service) connects to.
const MPRIS_SOCK = process.env.LPV_MPRIS_SOCK || defaultMprisSock();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const PLACEHOLDER = `<!doctype html><meta charset="utf-8"><title>LP Turntable</title>
<body style="background:#111;color:#ddd;font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0">
<p>LP Turntable helper is running, but <code>public/index.html</code> is not installed yet.</p></body>`;

// ---------------------------------------------------------------- audio pipeline

const capture = new Capture();
const analyzer = new Analyzer({ sampleRate: SAMPLE_RATE });
const BYTES_PER_MS = (SAMPLE_RATE * CHANNELS * 2) / 1000;
let lastPcmAt = 0; // wall clock up to which PCM (real or synthetic) has been fed
let gapTimer = null;

function feed(buf, tEnd) {
  for (const frame of analyzer.pushBuffer(buf, tEnd)) {
    const delay = PACE_MS > 0 ? frame.t + PACE_MS - Date.now() : 0;
    if (delay > 0) setTimeout(broadcastFrame, delay, frame);
    else broadcastFrame(frame);
  }
}

capture.on('data', (buf) => {
  const now = Date.now();
  lastPcmAt = now;
  feed(buf, now);
});

function startPipeline() {
  if (!CAPTURE_ENABLED) return;
  analyzer.reset();
  lastPcmAt = Date.now();
  capture.start();
  // While the sink is suspended (nothing playing) pw-record delivers nothing; synthesize silence so
  // frames keep flowing with silent=true and levels decay as the protocol requires.
  gapTimer ??= setInterval(() => {
    const now = Date.now();
    if (capture.state !== 'running' || now - lastPcmAt < GAP_FILL_MS) return;
    const ms = Math.min(now - lastPcmAt, 1000);
    feed(Buffer.alloc(Math.round(ms * BYTES_PER_MS / 4) * 4), now);
    lastPcmAt = now;
  }, 50);
}

function stopPipeline() {
  clearInterval(gapTimer);
  gapTimer = null;
  return capture.stop();
}

capture.on('status', (status) => {
  console.log(`[capture] ${status.capture}${status.message ? `: ${status.message}` : ''}`);
  broadcast(JSON.stringify({ type: 'status', ...status }));
});

// ---------------------------------------------------------------- HTTP

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), ...extra });
  res.end(res.req.method === 'HEAD' ? undefined : body);
}

// Everything the SPA loads: own scripts/CSS, Spotify CDN covers (direct, else via /img), Spotify Web API and
// token endpoint, and the helper WebSocket. No inline script/style; element.style from JS is not CSP-governed.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob: https://i.scdn.co https://*.scdn.co https://*.spotifycdn.com",
  `connect-src 'self' https://api.spotify.com https://accounts.spotify.com ws://127.0.0.1:${PORT} ws://localhost:${PORT}`,
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join('; ');
const SECURITY_HEADERS = { 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' };

function serveIndex(res) {
  const file = path.join(PUBLIC_DIR, 'index.html');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 200, MIME['.html'], PLACEHOLDER, { 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
    send(res, 200, MIME['.html'], data, { 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
  });
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, 'text/plain', 'bad path\n');
  }
  if (rel.includes('\0')) return send(res, 400, 'text/plain', 'bad path\n');
  const file = path.resolve(PUBLIC_DIR, '.' + path.posix.normalize('/' + rel));
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
    return send(res, 403, 'text/plain', 'forbidden\n');
  }
  const ext = path.extname(file).toLowerCase();
  if (file === PUBLIC_DIR || !ext) return serveIndex(res); // SPA routes such as /callback

  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'text/plain', 'not found\n');
    if (ext === '.html' && path.basename(file) === 'index.html') return serveIndex(res);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
  });
}

function sendJson(res, status, obj) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(obj), { 'Cache-Control': 'no-store' });
}

// POST /api/window/fullscreen {"mode":"add"|"remove"|"toggle"}: same-origin pages and the launcher only.
function handleFullscreenPost(req, res) {
  if (!isAllowedOrigin(req.headers.origin, PORT)) return send(res, 403, 'text/plain', 'forbidden\n');
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return send(res, 415, 'text/plain', 'expected application/json\n');
  if (Number(req.headers['content-length']) > MAX_POST_BYTES) {
    return send(res, 413, 'text/plain', 'too large\n', { Connection: 'close' });
  }
  const chunks = [];
  let size = 0;
  let tooBig = false;
  req.on('data', (c) => {
    if (tooBig) return;
    size += c.length;
    if (size <= MAX_POST_BYTES) return chunks.push(c);
    tooBig = true;
    send(res, 413, 'text/plain', 'too large\n', { Connection: 'close' });
  });
  req.on('end', () => {
    if (tooBig) return;
    let mode;
    try {
      mode = JSON.parse(Buffer.concat(chunks).toString('utf8'))?.mode;
    } catch {
      return send(res, 400, 'text/plain', 'bad json\n');
    }
    if (mode !== 'add' && mode !== 'remove' && mode !== 'toggle') {
      return send(res, 400, 'text/plain', 'mode must be add, remove or toggle\n');
    }
    setFullscreen(mode)
      .then((state) => sendJson(res, state.ok ? 200 : 503, state))
      .catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  });
}

const server = http.createServer((req, res) => {
  if (!isAllowedHost(req.headers.host, PORT)) return send(res, 421, 'text/plain', 'misdirected request\n');
  let url;
  try {
    url = new URL(req.url, `http://${HOST}:${PORT}`);
  } catch {
    return send(res, 400, 'text/plain', 'bad request\n');
  }
  if (url.pathname.startsWith('/sp/')) {
    handleSpotifyProxy(req, res, (origin) => isAllowedOrigin(origin, PORT)).catch((err) => {
      console.error(`[spotify] proxy error: ${err.message}`);
      if (!res.headersSent) send(res, 500, 'text/plain', 'proxy error\n');
      else res.destroy();
    });
    return;
  }
  if (url.pathname === '/api/window/fullscreen') {
    if (req.method === 'POST') return handleFullscreenPost(req, res);
    return send(res, 405, 'text/plain', 'method not allowed\n', { Allow: 'POST' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(res, 405, 'text/plain', 'method not allowed\n', { Allow: 'GET, HEAD' });
  }
  if (url.pathname === '/api/health') {
    const body = JSON.stringify({
      ok: true, version: VERSION, capture: capture.state, clients: wss.clients.size, mpris: mpris.connected() ? 'connected' : 'absent',
    });
    return send(res, 200, 'application/json; charset=utf-8', body, { 'Cache-Control': 'no-store' });
  }
  if (url.pathname === '/api/spotify-status') return sendJson(res, 200, spotifyStatus());
  if ((url.pathname === '/api/window' || url.pathname === '/img') && !isAllowedFetch(req.headers, PORT)) {
    return send(res, 403, 'text/plain', 'forbidden\n');
  }
  if (url.pathname === '/api/window') {
    getWindowState()
      .then((state) => sendJson(res, state.ok ? 200 : 503, state))
      .catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
    return;
  }
  if (url.pathname === '/img') {
    handleImageProxy(req, res, url.searchParams);
    return;
  }
  serveStatic(req, res, url.pathname);
});

// ---------------------------------------------------------------- WebSocket

const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
const allowedOrigins = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`, `http://[::1]:${PORT}`]);
let stopTimer = null;

function reject(socket, status, text) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  if (!isAllowedHost(req.headers.host, PORT)) return reject(socket, 421, 'Misdirected Request');
  let pathname;
  try {
    pathname = new URL(req.url, `http://${HOST}`).pathname;
  } catch {
    return reject(socket, 400, 'Bad Request');
  }
  if (pathname !== '/ws') return reject(socket, 404, 'Not Found');
  const origin = req.headers.origin;
  if (origin !== undefined && !allowedOrigins.has(origin)) return reject(socket, 403, 'Forbidden');
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

function broadcast(text) {
  for (const ws of wss.clients) {
    if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < MAX_WS_BUFFER) ws.send(text);
  }
}

function broadcastFrame(frame) {
  if (wss.clients.size) broadcast(JSON.stringify(frame));
}

wss.on('connection', (ws) => {
  ws.on('error', () => {});
  ws.on('message', () => {}); // protocol is server -> client only
  if (stopTimer) {
    clearTimeout(stopTimer);
    stopTimer = null;
  }
  if (!capture.wanted) startPipeline();
  ws.send(JSON.stringify({ type: 'status', ...capture.status() }));
  ws.send(lastMpris);
  ws.on('close', () => {
    if (wss.clients.size > 0 || stopTimer) return;
    stopTimer = setTimeout(() => {
      stopTimer = null;
      if (wss.clients.size === 0) stopPipeline();
    }, STOP_DELAY_MS);
  });
});

// ---------------------------------------------------------------- MPRIS (Spotify desktop app) -> page

let lastMpris = JSON.stringify(absentEvent());
const mpris = startMprisServer({
  sockPath: MPRIS_SOCK,
  log: (msg) => console.log(`[mpris] ${msg}`),
  onEvent: (ev) => {
    const text = JSON.stringify(ev);
    if (text === lastMpris) return;
    lastMpris = text;
    broadcast(text);
  },
});

// ---------------------------------------------------------------- lifecycle

server.on('error', (err) => {
  console.error(`[http] ${err.message}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`[http] LP Turntable helper on http://${HOST}:${PORT}/ (public: ${PUBLIC_DIR})`);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[main] ${signal}: shutting down`);
  const force = setTimeout(() => process.exit(0), 3000);
  force.unref();
  clearTimeout(stopTimer);
  mpris.close();
  for (const ws of wss.clients) ws.terminate();
  server.close();
  await stopPipeline();
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGHUP', () => shutdown('SIGHUP'));
process.on('exit', () => capture.killNow());
