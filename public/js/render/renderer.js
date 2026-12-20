// Frame loop + scene composition. Everything heavy is cached: the record
// (rotated per frame), its gloss, drop shadow and spindle, the tonearm and its
// shadows (rotated sprites). Per frame: the low-res WebGL colour field, then
// on a transparent canvas: shadow, record, gloss, spindle, arm. Frame rate:
// see _maxFps; the loop stops while the page is hidden.

import { computeLayout } from '../lib/geometry.js';
import { clamp, damp } from '../lib/util.js';
import { paletteFromImage, paletteFromText, DEFAULT_PALETTE } from '../lib/palette.js';
import { makeAudioFrame } from '../audio-ws.js';
import { proxied } from '../spotify.js';
import { buildRecord, buildGloss, buildDropShadow, buildSpindle, vinylSeed, bandCount } from './vinyl.js';
import { buildTonearm, drawTonearm, setArmAccent } from './tonearm.js';
import { Gradient } from './gradient.js';

const ART_CACHE = 24;
const LEFT = { x: -1, y: 0 };
const RIGHT = { x: 1, y: 0 };
// The canvas overhangs the window by this much on every side so the kiosk's
// burn-in drift (+-6 px) never shows a cut edge on the cropped record.
const BLEED = 16;

export function trackKey(t) {
  if (!t) return null;
  return t.image ? `img:${t.image}` : `noimg:${t.albumId}|${t.name}`;
}

function loadImage(url, timeoutMs = 7000) {
  return new Promise((resolve) => {
    const img = new Image();
    // Spotify's CDN sends Access-Control-Allow-Origin: *, so a CORS load keeps canvas pixels readable.
    if (/^https:/.test(url)) img.crossOrigin = 'anonymous';
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    img.decoding = 'async';
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = url;
  });
}

export class Renderer {
  constructor({ canvas, deck, player, feed, theme, prefs }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.deck = deck;
    this.player = player;
    this.feed = feed;
    this.theme = theme;
    this.prefs = prefs;
    this.field = new Gradient(document.getElementById('bg'));
    this.A = makeAudioFrame();
    this.vis = { energy: 0, level: 0 };
    this.L = null;
    this.dpr = 1;
    this.layers = {};
    this.record = null;
    this.art = new Map();
    this.wantKey = undefined;
    this.wantTrack = null;
    this.shownKey = undefined;
    this.shownTrack = null;
    this.shownEntry = null;
    this.swapOff = { x: 0, y: 0, spin: 0, visible: true };
    this.hoverArm = 0;
    this.night = false;
    this.nightK = 0;
    /** Scene origin inside the canvas (read by the pointer router). */
    this.cam = { x: BLEED, y: BLEED };
    this.lift = { x: 0, v: 0 }; // spring-followed arm lift
    this.lastInputAt = performance.now();
    this.onFrame = null;
    this.frameMs = 0; // smoothed time between drawn frames (diagnostics)
    this._raf = 0;
    this._lastDraw = 0;
    this._resizeAt = 0;
    this.delay = prefs.get('delay');
    this.quality = prefs.get('quality');
    prefs.on('change', ({ key, value }) => {
      if (key === 'delay') this.delay = value;
      if (key === 'quality') this.quality = value;
    });
    this._loop = () => this._frame();
    window.addEventListener('resize', () => {
      this._resizeAt = performance.now() + 120;
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.stop();
      else this.start();
    });
    this.resize();
  }

  resize() {
    const W = Math.max(320, window.innerWidth);
    const H = Math.max(240, window.innerHeight);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.dpr = dpr;
    this.canvas.width = Math.round((W + 2 * BLEED) * dpr);
    this.canvas.height = Math.round((H + 2 * BLEED) * dpr);
    const L = computeLayout(W, H);
    this.L = L;
    this.field.resize(W, H);
    this.layers.gloss = buildGloss(L, dpr);
    this.layers.shadow = buildDropShadow(L, dpr);
    this.layers.spindle = buildSpindle(L, dpr);
    this.layers.arm = buildTonearm(L, dpr, this.shownEntry && this.shownEntry.palette ? this.shownEntry.palette : DEFAULT_PALETTE);
    this._buildVinyl();
    this.emitLayout();
  }

  emitLayout() {
    if (this.onLayout) this.onLayout(this.L);
  }

  _buildVinyl() {
    const t = this.shownTrack;
    const e = this.shownEntry;
    if (!t) {
      this.record = null;
      return;
    }
    const seed = vinylSeed(t);
    this.record = buildRecord(this.L, this.dpr, {
      seed,
      bands: bandCount(t, seed),
      art: e ? e.img : null,
      palette: e && e.palette ? e.palette : DEFAULT_PALETTE,
      title: t.name,
      artist: t.artists,
    });
  }

  ensureArt(track) {
    const key = trackKey(track);
    if (!key || this.art.has(key)) return;
    const entry = { state: 'loading', img: null, palette: null };
    this.art.set(key, entry);
    while (this.art.size > ART_CACHE) this.art.delete(this.art.keys().next().value);
    const fallback = () => paletteFromText(`${track.album || ''}${track.name}`);
    if (!track.image) {
      entry.state = 'ready';
      entry.palette = fallback();
      return;
    }
    // Straight from Spotify's CDN first (works without the helper); the helper's /img proxy as the second try.
    loadImage(track.image)
      .then((img) => img || loadImage(proxied(track.image)))
      .then((img) => {
      entry.img = img;
      if (img) {
        try {
          entry.palette = paletteFromImage(img);
        } catch {
          entry.palette = fallback(); // unreadable pixels (should not happen via /img)
        }
      } else {
        entry.palette = fallback();
      }
      entry.state = 'ready';
    });
  }

  _show(track, now) {
    const key = trackKey(track);
    const entry = key ? this.art.get(key) : null;
    this.shownKey = key;
    this.shownTrack = track;
    this.shownEntry = entry || null;
    this._buildVinyl();
    const palette = entry && entry.palette ? entry.palette : DEFAULT_PALETTE;
    this.theme.setPalette(palette, now);
    setArmAccent(this.layers.arm, palette);
  }

  /** Record identity / swap bookkeeping, once per frame. */
  _syncRecord(now) {
    const deck = this.deck;
    const t = this.player.track;
    const key = trackKey(t);
    if (key !== this.wantKey) {
      const prev = this.wantTrack;
      this.wantKey = key;
      this.wantTrack = t;
      if (t) this.ensureArt(t);
      if (t && prev && this.shownKey && !deck.swap && prev.id !== t.id && prev.albumId !== t.albumId) {
        deck.startSwap('auto', LEFT, RIGHT, this.shownKey, now);
        deck.swapApiDone(now);
      }
    } else if (t) {
      this.wantTrack = t;
    }
    const entry = key ? this.art.get(key) : null;
    const artReady = !key || (entry && entry.state === 'ready');
    const sw = deck.swap;
    if (sw && sw.phase === 'wait') {
      if (artReady && sw.apiDone && (key !== sw.fromKey || now - sw.apiDoneAt > 1500)) {
        if (key !== this.shownKey) this._show(t, now);
        deck.swapEnter(now);
      }
    } else if (!sw && key !== this.shownKey && artReady) {
      if (key || this.shownKey === undefined) this._show(t, now);
    }
  }

  start() {
    if (this._raf || document.hidden) return;
    this._lastDraw = 0;
    this._raf = requestAnimationFrame(this._loop);
  }

  stop() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  noteInput() {
    this.lastInputAt = performance.now();
  }

  /**
   * 60 fps only while something moves on the deck (record turning, arm,
   * swap, scratch) or the user is interacting; 절전 (quality 'low') caps that
   * at 30. With the record still only the colour field drifts: 20 fps.
   */
  _maxFps(now) {
    if (this.night) return 12;
    const busy = this.deck.isAnimating() || Math.abs(this.lift.v) > 0.01 || now - this.lastInputAt < 1500;
    if (!busy) return 20;
    return this.quality === 'low' ? 30 : 60;
  }

  _frame() {
    this._raf = requestAnimationFrame(this._loop);
    const now = performance.now();
    if (this._resizeAt && now >= this._resizeAt) {
      this._resizeAt = 0;
      this.resize();
    }
    const minGap = 1000 / this._maxFps(now) - 2;
    if (this._lastDraw && now - this._lastDraw < minGap) return;
    const dt = this._lastDraw ? Math.min(0.1, Math.max(0.001, (now - this._lastDraw) / 1000)) : 1 / 60;
    if (this._lastDraw) this.frameMs += (now - this._lastDraw - this.frameMs) * 0.05;
    this._lastDraw = now;
    this.draw(now, dt);
  }

  draw(now, dt) {
    const { ctx, L, deck, player, theme, vis } = this;
    const dpr = this.dpr;
    const A = this.feed.sample(Date.now() - this.delay, this.A);

    vis.energy = damp(vis.energy, A.energy, 2, dt);
    vis.level = damp(vis.level, A.active ? 1 : 0, 1.5, dt);

    this._syncRecord(now);
    const dur = player.durationMs;
    const posMs = deck.scratch ? deck.scratch.posMs : player.progressAt(now);
    deck.update(now, dt, { L, hasTrack: !!player.track, isPlaying: player.isPlaying, progress: dur ? posMs / dur : 0 });
    theme.update(now);

    // living colour field (GPU, ~1/7 resolution)
    this.nightK = damp(this.nightK, this.night ? 1 : 0, 1.2, dt);
    const lv = vis.level;
    const speed = (1 + 1.1 * clamp(vis.energy * 2, 0, 1) * lv) * (1 - 0.97 * this.nightK);
    this.field.setColors(theme.cur);
    // Brightness and blob size stay steady (no beat/bass pumping); only the drift speed follows the music's energy.
    this.field.render(dt, speed, 0, 0.72 * (1 - 0.7 * this.nightK));

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, BLEED * dpr, BLEED * dpr);

    const sp = L.spindle;
    const R = L.R;
    const rec = this.record;
    const off = deck.swapOffset(L, now, this.swapOff);
    if (rec && off.visible) {
      const ox = sp.x + off.x;
      const oy = sp.y + off.y;
      const sh = this.layers.shadow;
      const lifted = deck.swap ? 1 : 0;
      const e = sh.extent * (1 + 0.04 * lifted);
      ctx.drawImage(sh.canvas, ox - e + R * 0.01, oy - e + R * (0.045 + 0.04 * lifted), e * 2, e * 2);
      const ang = deck.angle + off.spin;
      const blur = deck.scratch ? clamp(Math.abs(deck.omega) / 22, 0, 1) : 0;
      this._rotated(rec.canvas, ox, oy, ang, R, 1);
      if (blur > 0.06) {
        const spread = blur * 0.06 * Math.sign(deck.omega);
        this._rotated(rec.canvas, ox, oy, ang - spread, R, 0.4);
        this._rotated(rec.canvas, ox, oy, ang - spread * 2, R, 0.2);
      }
      ctx.drawImage(this.layers.gloss, ox - R, oy - R, R * 2, R * 2);
      const spd = this.layers.spindle;
      ctx.drawImage(spd.canvas, ox - spd.size / 2, oy - spd.size / 2, spd.size, spd.size);
    }

    // arm lift follows the deck through a slightly under-damped spring
    const lf = this.lift;
    const acc = 260 * (deck.arm.lift - lf.x) - 21 * lf.v;
    lf.v += acc * dt;
    lf.x += lf.v * dt;
    if (Math.abs(lf.v) < 0.002 && Math.abs(deck.arm.lift - lf.x) < 0.002) {
      lf.x = deck.arm.lift;
      lf.v = 0;
    }
    drawTonearm(ctx, L, this.layers.arm, deck.arm.theta, clamp(lf.x, -0.06, 1.12));

    if (this.onFrame) this.onFrame(now, posMs, dur);
  }

  _rotated(img, x, y, angle, r, alpha) {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.drawImage(img, -r, -r, r * 2, r * 2);
    ctx.restore();
  }
}
