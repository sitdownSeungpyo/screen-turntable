// Kiosk window fullscreen via the X11 window manager (EWMH). Chrome's own --kiosk/--start-fullscreen and
// the page's Fullscreen API leave GNOME's top bar and dock visible here, so the helper finds the app
// window(s) with xprop and asks the WM directly (x11fs.py sends a _NET_WM_STATE ClientMessage).

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const X11FS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'x11fs.py');
const PROFILE = path.resolve(
  process.env.LPV_CHROME_PROFILE || path.join(os.homedir(), '.local', 'share', 'lp-turntable', 'chrome-profile'),
);
const APP_INSTANCE = '127.0.0.1'; // WM_CLASS instance Chrome gives an --app=http://127.0.0.1:<port>/ window
const EXEC_TIMEOUT_MS = 2000;
const SETTLE_MS = 300;
const SETTLE_TRIES = 4;
const MODES = new Set(['add', 'remove', 'toggle']);

/** Window ids from `xprop -root _NET_CLIENT_LIST` output, e.g. "...: window id # 0x2400008, 0x2c00003". */
export function parseClientList(out) {
  const m = /_NET_CLIENT_LIST\(WINDOW\): window id #(.*)/.exec(String(out));
  if (!m) return [];
  return m[1].split(',').map((s) => s.trim()).filter((s) => /^0x[0-9a-f]{1,8}$/i.test(s));
}

/** {instance, class, pid, fullscreen} from `xprop -id <w> WM_CLASS _NET_WM_PID _NET_WM_STATE` output. */
export function parseWindowProps(out) {
  const text = String(out);
  const cls = /^WM_CLASS\(STRING\) = "((?:[^"\\]|\\.)*)", "((?:[^"\\]|\\.)*)"/m.exec(text);
  const pid = /^_NET_WM_PID\(CARDINAL\) = (\d+)\s*$/m.exec(text);
  const state = /^_NET_WM_STATE\(ATOM\) =(.*)$/m.exec(text);
  return {
    instance: cls ? cls[1] : null,
    class: cls ? cls[2] : null,
    pid: pid ? Number(pid[1]) : null,
    fullscreen: !!state && state[1].split(',').some((a) => a.trim() === '_NET_WM_STATE_FULLSCREEN'),
  };
}

/**
 * True if a /proc/<pid>/cmdline value carries --user-data-dir=<profile> as a whole argument. Chrome rewrites
 * its argv into one space-joined string, so both NUL and space count as separators.
 */
export function cmdlineHasProfile(cmdline, profile) {
  const flag = `--user-data-dir=${profile}`;
  const text = String(cmdline);
  for (let i = text.indexOf(flag); i !== -1; i = text.indexOf(flag, i + 1)) {
    const before = i === 0 ? '' : text[i - 1];
    const after = text[i + flag.length] ?? '';
    if ((before === '' || before === ' ' || before === '\0') && (after === '' || after === ' ' || after === '\0')) {
      return true;
    }
  }
  return false;
}

/** Process group id from a /proc/<pid>/stat line ("pid (comm) state ppid pgrp ..."; comm may hold spaces). */
export function parsePgrp(stat) {
  const text = String(stat);
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  const pgrp = Number(fields[2]);
  return Number.isInteger(pgrp) && pgrp > 0 ? pgrp : null;
}

/**
 * {NAME: value} from `systemctl --user show-environment` output (one NAME=value per line). systemd quotes values
 * with special characters as $'...' (C escapes); plain and simply quoted forms are unwrapped.
 */
export function parseSystemdEnv(out) {
  const env = {};
  for (const line of String(out).split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
    if (!m) continue;
    let v = m[2];
    if (v.startsWith("$'") && v.endsWith("'") && v.length >= 3) {
      v = v.slice(2, -1).replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t' })[c] ?? c);
    } else if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) {
      v = v.slice(1, -1);
    }
    env[m[1]] = v;
  }
  return env;
}

/**
 * The X connection settings: the process env first, then the user manager's environment (GNOME imports DISPLAY and
 * XAUTHORITY there after login, i.e. after this service may have started), then DISPLAY=:0 and GDM's per-user
 * Xauthority if that file exists. Pure: `exists(path)` checks a file. {DISPLAY, XAUTHORITY?, source}.
 */
export function resolveXEnv(procEnv, userEnv, uid, exists) {
  const DISPLAY = procEnv.DISPLAY || userEnv.DISPLAY || ':0';
  const gdm = `/run/user/${uid}/gdm/Xauthority`;
  const XAUTHORITY = procEnv.XAUTHORITY || userEnv.XAUTHORITY || (exists(gdm) ? gdm : undefined);
  const source = procEnv.DISPLAY ? 'process' : userEnv.DISPLAY ? 'systemd' : 'default';
  return XAUTHORITY ? { DISPLAY, XAUTHORITY, source } : { DISPLAY, source };
}

class WindowError extends Error {}

let xEnvCache = null;

function userManagerEnv() {
  return new Promise((resolve) => {
    execFile('systemctl', ['--user', 'show-environment'], { timeout: EXEC_TIMEOUT_MS, maxBuffer: 256 * 1024 }, (err, stdout) => {
      resolve(err ? {} : parseSystemdEnv(stdout));
    });
  });
}

/** Env for xprop / x11fs.py; cached once DISPLAY came from a real source (process env or the user manager). */
async function xEnv() {
  if (xEnvCache) return xEnvCache;
  const need = !process.env.DISPLAY || !process.env.XAUTHORITY;
  const user = need ? await userManagerEnv() : {};
  const x = resolveXEnv(process.env, user, process.getuid ? process.getuid() : 1000, (f) => fs.existsSync(f));
  const env = { ...process.env, DISPLAY: x.DISPLAY };
  if (x.XAUTHORITY) env.XAUTHORITY = x.XAUTHORITY;
  if (x.source !== 'default') xEnvCache = env;
  return env;
}

async function run(file, args) {
  const env = await xEnv();
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: EXEC_TIMEOUT_MS, maxBuffer: 256 * 1024, env }, (err, stdout, stderr) => {
      if (err) reject(new WindowError(`${path.basename(file)}: ${String(stderr).trim().split('\n')[0] || err.message}`));
      else resolve(stdout);
    });
  });
}

function readProc(pid, name) {
  try {
    return fs.readFileSync(`/proc/${pid}/${name}`, 'latin1');
  } catch {
    return '';
  }
}

function pidUsesProfile(pid) {
  if (cmdlineHasProfile(readProc(pid, 'cmdline'), PROFILE)) return true;
  const pgrp = parsePgrp(readProc(pid, 'stat'));
  return pgrp !== null && pgrp !== pid && cmdlineHasProfile(readProc(pgrp, 'cmdline'), PROFILE);
}

/** The kiosk app windows: [{id, fullscreen}]. */
async function findAppWindows() {
  const ids = parseClientList(await run('xprop', ['-root', '_NET_CLIENT_LIST']));
  const found = [];
  for (const id of ids) {
    let props;
    try {
      props = parseWindowProps(await run('xprop', ['-id', id, 'WM_CLASS', '_NET_WM_PID', '_NET_WM_STATE']));
    } catch {
      continue; // window closed in the meantime
    }
    if (props.instance !== APP_INSTANCE || props.pid === null || !pidUsesProfile(props.pid)) continue;
    found.push({ id, fullscreen: props.fullscreen });
  }
  return found;
}

function summary(windows) {
  if (!windows.length) return { ok: false, error: 'no turntable app window found', windows: 0, fullscreen: false };
  return { ok: true, windows: windows.length, fullscreen: windows.every((w) => w.fullscreen) };
}

function failure(err) {
  if (err instanceof WindowError) return { ok: false, error: err.message };
  throw err;
}

/** {ok:true, windows:N, fullscreen} or {ok:false, error}. */
export function getWindowState() {
  inflight ??= (async () => {
    try {
      return summary(await findAppWindows());
    } catch (err) {
      return failure(err);
    }
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

let inflight = null; // concurrent getWindowState() callers share one xprop sweep

/** mode: 'add' | 'remove' | 'toggle'. Resolves to the state re-read after the WM has acted. */
export async function setFullscreen(mode) {
  if (!MODES.has(mode)) return { ok: false, error: 'mode must be add, remove or toggle' };
  try {
    const windows = await findAppWindows();
    if (!windows.length) return summary(windows);
    // toggle all windows the same way, so several windows can't end up out of step
    const target = mode === 'toggle' ? !windows.every((w) => w.fullscreen) : mode === 'add';
    for (const w of windows) {
      if (w.fullscreen !== target) await run('python3', ['-I', X11FS, w.id, target ? 'add' : 'remove']);
    }
    let state;
    for (let i = 0; i < SETTLE_TRIES; i++) {
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      state = summary(await findAppWindows());
      if (!state.ok || state.fullscreen === target) break;
    }
    return state;
  } catch (err) {
    return failure(err);
  }
}
