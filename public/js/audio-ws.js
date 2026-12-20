// Audio analysis frames from the local helper (ws://<origin>/ws), buffered so
// the renderer can show the frame for (now - visual delay), interpolated.
// Synthetic frames (demo) are pushed through the same buffer.
// "mpris" messages (Spotify desktop app state) are re-emitted as 'mpris' events.

import { Emitter, clamp } from './lib/util.js';

const SLOTS = 256;
const NB = 32;
const FIELDS = ['rms', 'rmsL', 'rmsR', 'bass', 'mid', 'treble', 'flux'];

function makeSlot() {
  return { t: 0, silent: true, rms: 0, rmsL: 0, rmsR: 0, bass: 0, mid: 0, treble: 0, flux: 0, beat: false, beatStrength: 0, bpm: 0, bands: new Float32Array(NB) };
}

/** Output object filled by sample(); reuse one per renderer. */
export function makeAudioFrame() {
  const f = makeSlot();
  f.active = false;
  f.energy = 0;
  return f;
}

export class AudioFeed extends Emitter {
  constructor(url) {
    super();
    this.url = url;
    this.ring = Array.from({ length: SLOTS }, makeSlot);
    this.head = 0;
    this.count = 0;
    this.ws = null;
    this.backoff = 1000;
    this.connected = false;
    this.capture = null;
    this.lastWsFrameAt = 0;
    this.lastWsAudioAt = 0;
    this.syntheticActive = false;
    this._lastT = 0;
    this._energy = 0;
    this._timer = null;
    this._stopped = false;
  }

  connect() {
    if (this._stopped) return;
    let ws;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this._retry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.backoff = 1000;
      this.emit('status', this.status());
    };
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'frame') this.push(msg, 'ws');
      else if (msg.type === 'mpris') this.emit('mpris', msg);
      else if (msg.type === 'status') {
        this.capture = msg.capture || null;
        this.emit('status', this.status());
      }
    };
    ws.onerror = () => {
      // onclose follows and schedules the reconnect.
    };
    ws.onclose = () => {
      const was = this.connected;
      this.connected = false;
      this.ws = null;
      if (was) this.emit('status', this.status());
      this._retry();
    };
  }

  _retry() {
    if (this._stopped) return;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(10000, this.backoff * 2);
  }

  close() {
    this._stopped = true;
    clearTimeout(this._timer);
    if (this.ws) this.ws.close();
  }

  /** 'offline' | 'idle' | 'live' */
  status(now = Date.now()) {
    if (!this.connected) return 'offline';
    return now - this.lastWsAudioAt < 1500 ? 'live' : 'idle';
  }

  /** True when the helper is delivering real (non-silent) audio. */
  hasLiveSource(now = Date.now()) {
    return now - this.lastWsAudioAt < 1500;
  }

  push(f, source = 'ws') {
    const now = Date.now();
    if (source === 'ws') {
      const prevLive = this.status(now);
      this.lastWsFrameAt = now;
      if (!f.silent) this.lastWsAudioAt = now;
      if (this.status(now) !== prevLive) this.emit('status', this.status(now));
      // Silent helper frames would interleave with synthetic demo frames.
      if (f.silent && this.syntheticActive) return;
    }
    const s = this.ring[this.head];
    s.t = Number(f.t) || now;
    s.silent = !!f.silent;
    for (let i = 0; i < FIELDS.length; i++) {
      const v = Number(f[FIELDS[i]]);
      s[FIELDS[i]] = Number.isFinite(v) ? clamp(v, 0, 1) : 0;
    }
    s.beat = !!f.beat;
    s.beatStrength = Number(f.beatStrength) || 0;
    s.bpm = Number(f.bpm) || 0;
    const bands = f.bands;
    for (let i = 0; i < NB; i++) {
      const v = bands ? Number(bands[i]) : 0;
      s.bands[i] = Number.isFinite(v) ? clamp(v, 0, 1) : 0;
    }
    this.head = (this.head + 1) % SLOTS;
    if (this.count < SLOTS) this.count++;
  }

  _slot(back) {
    // back = 0 -> newest
    return this.ring[(this.head - 1 - back + SLOTS * 2) % SLOTS];
  }

  /**
   * Fill `out` with the frame at wall-clock time T (ms, Date.now() basis),
   * interpolating between neighbours. Beat flags crossed since the previous
   * call are reported once.
   */
  sample(T, out) {
    const dt = this._lastT ? clamp(T - this._lastT, 0, 1000) : 0;
    out.beat = false;
    out.beatStrength = 0;
    let ai = -1;
    for (let k = 0; k < this.count; k++) {
      const s = this._slot(k);
      if (s.t > T) continue;
      if (ai < 0) ai = k;
      if (s.t <= this._lastT) break;
      if (s.beat) {
        out.beat = true;
        if (s.beatStrength > out.beatStrength) out.beatStrength = s.beatStrength;
      }
    }
    const a = ai >= 0 ? this._slot(ai) : null;
    if (!a || T - a.t > 400) {
      out.silent = true;
      out.active = false;
      for (let i = 0; i < FIELDS.length; i++) out[FIELDS[i]] = 0;
      out.bands.fill(0);
      out.bpm = 0;
    } else {
      const b = ai > 0 ? this._slot(ai - 1) : null;
      const w = b && b.t > a.t ? clamp((T - a.t) / (b.t - a.t), 0, 1) : 0;
      const bb = b || a;
      for (let i = 0; i < FIELDS.length; i++) {
        const key = FIELDS[i];
        out[key] = a[key] + (bb[key] - a[key]) * w;
      }
      for (let i = 0; i < NB; i++) out.bands[i] = a.bands[i] + (bb.bands[i] - a.bands[i]) * w;
      out.silent = a.silent && bb.silent;
      out.active = !out.silent;
      out.bpm = a.bpm;
      out.t = T;
    }
    // Rolling energy (~4 s time constant).
    if (dt > 0) this._energy += (out.rms - this._energy) * (1 - Math.exp(-dt / 4000));
    out.energy = this._energy;
    this._lastT = T;
    return out;
  }
}
