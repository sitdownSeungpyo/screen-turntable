// Album palette theme: ~1.5 s cross-fade of all colours, tinted sprite sets for
// the canvas (old + new drawn with complementary alpha during the fade) and
// CSS variables for the DOM chrome.

import { DEFAULT_PALETTE, clonePalette } from './lib/palette.js';
import { clamp, easeInOutCubic, mixRgb, rgbCss } from './lib/util.js';

const KEYS = ['dominant', 'accent1', 'accent2'];
const FADE_MS = 1500;
const SPRITE = 128;

function glowSprite(c) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = SPRITE;
  const g = cv.getContext('2d');
  const h = SPRITE / 2;
  const rg = g.createRadialGradient(h, h, 0, h, h, h);
  rg.addColorStop(0, rgbCss(c, 1));
  rg.addColorStop(0.25, rgbCss(c, 0.55));
  rg.addColorStop(0.55, rgbCss(c, 0.18));
  rg.addColorStop(1, rgbCss(c, 0));
  g.fillStyle = rg;
  g.fillRect(0, 0, SPRITE, SPRITE);
  return cv;
}

function bokehSprite(c) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = SPRITE;
  const g = cv.getContext('2d');
  const h = SPRITE / 2;
  const rg = g.createRadialGradient(h, h, 0, h, h, h - 2);
  rg.addColorStop(0, rgbCss(c, 0.42));
  rg.addColorStop(0.72, rgbCss(c, 0.5));
  rg.addColorStop(0.88, rgbCss(c, 0.7));
  rg.addColorStop(0.96, rgbCss(c, 0.25));
  rg.addColorStop(1, rgbCss(c, 0));
  g.fillStyle = rg;
  g.beginPath();
  g.arc(h, h, h - 1, 0, Math.PI * 2);
  g.fill();
  return cv;
}

function buildSprites(p) {
  return {
    glow: KEYS.map((k) => glowSprite(p[k])),
    bokeh: KEYS.map((k) => bokehSprite(p[k])),
  };
}

export class Theme {
  constructor() {
    this.from = clonePalette(DEFAULT_PALETTE);
    this.to = clonePalette(DEFAULT_PALETTE);
    this.cur = clonePalette(DEFAULT_PALETTE);
    this.t0 = -1e9;
    this.fade = 1;
    this.spritesFrom = null;
    this.spritesTo = buildSprites(this.to);
    this._cssAt = 0;
    this._cssDone = false;
    this.css = { dominant: '', accent1: '', accent2: '' };
    this._applyCss();
  }

  setPalette(p, now = performance.now()) {
    const same = KEYS.every((k) => p[k].every((v, i) => Math.abs(v - this.to[k][i]) < 2));
    if (same) return;
    this.from = clonePalette(this.cur);
    // Mid-fade: the visible blend is approximated by the newer sprite set.
    this.spritesFrom = this.spritesTo;
    this.to = clonePalette(p);
    this.spritesTo = buildSprites(this.to);
    this.t0 = now;
    this.fade = 0;
    this._cssDone = false;
  }

  update(now) {
    const f = clamp((now - this.t0) / FADE_MS, 0, 1);
    this.fade = easeInOutCubic(f);
    for (const k of KEYS) mixRgb(this.cur[k], this.from[k], this.to[k], this.fade);
    if (f >= 1) this.spritesFrom = null;
    if (!this._cssDone && (now - this._cssAt > 100 || f >= 1)) {
      this._cssAt = now;
      this._applyCss();
      if (f >= 1) this._cssDone = true;
    }
  }

  _applyCss() {
    const st = document.documentElement.style;
    for (const k of KEYS) {
      const c = this.cur[k];
      this.css[k] = rgbCss(c);
      st.setProperty(`--c-${k}`, this.css[k]);
      st.setProperty(`--c-${k}-rgb`, `${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}`);
    }
  }

  /** Draw a themed sprite (set 'glow'|'bokeh', colour index 0..2) cross-faded. */
  drawSprite(ctx, set, idx, x, y, w, h, alpha) {
    if (alpha <= 0.002) return;
    const from = this.spritesFrom;
    if (from && this.fade < 1) {
      const a1 = alpha * (1 - this.fade);
      if (a1 > 0.002) {
        ctx.globalAlpha = a1;
        ctx.drawImage(from[set][idx], x, y, w, h);
      }
      ctx.globalAlpha = alpha * this.fade;
    } else {
      ctx.globalAlpha = alpha;
    }
    ctx.drawImage(this.spritesTo[set][idx], x, y, w, h);
  }
}
