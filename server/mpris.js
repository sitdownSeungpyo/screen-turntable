// MPRIS events from server/mpris-bridge.py (Spotify desktop app on the session bus) over a unix socket.
// The helper listens; the bridge connects and writes newline-delimited JSON, latest state first.
// Contract: docs/PROTOCOL.md ("mpris" message).

import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { validateImageUrl } from './imgproxy.js';

export const MAX_LINE = 4096;
const STATUSES = new Set(['Playing', 'Paused', 'Stopped', 'gone']);
const KINDS = new Set(['track', 'episode', 'ad', 'local', 'none', 'unknown']);
const TRACK_URI = /^spotify:track:[A-Za-z0-9]{22}$/;
const RETRY_MS = 5000;

/** $XDG_RUNTIME_DIR/lp-turntable/mpris.sock (a snap's per-app runtime dir maps back to the user's). */
export function defaultMprisSock(env = process.env, uid = process.getuid()) {
  const rt = (env.XDG_RUNTIME_DIR || `/run/user/${uid}`).replace(/\/snap\.[^/]+$/, '');
  return path.join(rt, 'lp-turntable', 'mpris.sock');
}

/** The state when no bridge is connected. */
export function absentEvent() {
  return { type: 'mpris', status: 'absent', trackUri: null, kind: 'none', title: '', artists: [], album: '', artUrl: '', lengthMs: 0 };
}

const text = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Bridge JSON -> {type:'mpris', ...} with every field checked, or null when unusable. */
export function sanitizeMprisEvent(obj) {
  if (!obj || typeof obj !== 'object' || !STATUSES.has(obj.status)) return null;
  const lengthMs = Number(obj.lengthMs);
  return {
    type: 'mpris',
    status: obj.status,
    trackUri: typeof obj.trackUri === 'string' && TRACK_URI.test(obj.trackUri) ? obj.trackUri : null,
    kind: KINDS.has(obj.kind) ? obj.kind : 'unknown',
    title: text(obj.title),
    artists: Array.isArray(obj.artists) ? obj.artists.filter((a) => typeof a === 'string' && a).slice(0, 10).map((a) => text(a, 200)) : [],
    album: text(obj.album),
    artUrl: validateImageUrl(obj.artUrl) ? obj.artUrl : '',
    lengthMs: Number.isFinite(lengthMs) && lengthMs > 0 ? Math.min(Math.round(lengthMs), 24 * 3600 * 1000) : 0,
  };
}

/**
 * Listen on `sockPath` for bridge connections. onEvent(event) gets every sanitized event, and absentEvent()
 * when the last bridge disconnects. A live listener already on the path (another helper) is left alone;
 * a stale socket file is replaced. Returns {connected(), close()}.
 */
export function startMprisServer({ sockPath, onEvent, log = () => {} }) {
  let server = null;
  let closed = false;
  let retryTimer = null;
  const conns = new Set();

  const onConn = (sock) => {
    conns.add(sock);
    log('bridge connected');
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.length > MAX_LINE) return sock.destroy();
        let ev = null;
        try {
          ev = sanitizeMprisEvent(JSON.parse(line));
        } catch {
          // ignore a bad line
        }
        if (ev) onEvent(ev);
      }
      if (buf.length > MAX_LINE) sock.destroy();
    });
    sock.on('error', () => {});
    sock.on('close', () => {
      conns.delete(sock);
      log('bridge disconnected');
      if (!conns.size && !closed) onEvent(absentEvent());
    });
  };

  const retry = (why) => {
    log(`${why}; retrying in ${RETRY_MS / 1000} s`);
    if (!closed) retryTimer = setTimeout(listen, RETRY_MS);
  };

  function listen() {
    retryTimer = null;
    if (closed) return;
    const dir = path.dirname(sockPath);
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const st = fs.lstatSync(dir);
      if (!st.isDirectory() || st.uid !== process.getuid()) return retry(`${dir} is not my directory`);
      if (st.mode & 0o077) fs.chmodSync(dir, 0o700);
    } catch (e) {
      return retry(`cannot prepare ${dir}: ${e.message}`);
    }
    let st = null;
    try {
      st = fs.lstatSync(sockPath);
    } catch {
      // nothing there
    }
    if (st && !st.isSocket()) return retry(`${sockPath} exists and is not a socket`);
    const go = () => {
      server = net.createServer(onConn);
      server.on('error', (e) => {
        server = null;
        retry(`listen ${sockPath}: ${e.message}`);
      });
      server.listen(sockPath, () => {
        try {
          fs.chmodSync(sockPath, 0o600);
        } catch {
          // dir is 0700 anyway
        }
        log(`listening on ${sockPath}`);
      });
    };
    if (!st) return go();
    // A socket file: in use by another live helper, or left over from a crash.
    const probe = net.connect(sockPath);
    probe.on('connect', () => {
      probe.destroy();
      retry(`${sockPath} is in use by another process`);
    });
    probe.on('error', () => {
      try {
        fs.unlinkSync(sockPath);
      } catch {
        // gone already
      }
      go();
    });
  }

  listen();
  return {
    connected: () => conns.size > 0,
    close() {
      closed = true;
      clearTimeout(retryTimer);
      for (const c of conns) c.destroy();
      if (server) {
        server.close();
        try {
          fs.unlinkSync(sockPath);
        } catch {
          // already removed
        }
      }
    },
  };
}
