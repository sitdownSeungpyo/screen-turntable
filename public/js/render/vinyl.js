// The record as a clean graphic disc: deep black, a handful of crisp groove
// rings, track-gap rings, the album-art label. Cached once per record and
// layout and only rotated per frame. The gloss (fixed while the disc turns,
// so rotation reads), the drop shadow and the spindle are separate cached
// sprites.

import { GEO } from '../lib/geometry.js';
import { clamp, hashString, mulberry32, TAU } from '../lib/util.js';
import { drawLabel } from './label.js';

const MAX_PX = 2048; // record bitmap edge (device px)
const GAP_W = 0.008; // track gap width (units of R)

export function vinylSeed(t) {
  return hashString(t ? `${t.albumId || ''}|${t.album || t.name}` : 'empty');
}

/** Tracks on this side: half the album's track count, else 5..7 from the seed. */
export function bandCount(t, seed) {
  const n = t && Number(t.albumTracks);
  if (n > 1) return clamp(Math.round(n / 2), 2, 9);
  return 5 + (seed % 3);
}

/** Radii (units of R) of the track gaps, outermost first. */
function gapRadii(seed, bands) {
  const rand = mulberry32(seed);
  const lens = Array.from({ length: bands }, () => 0.55 + rand() * 0.9);
  const total = lens.reduce((a, b) => a + b, 0);
  const span = GEO.leadR - GEO.runR - GAP_W * (bands - 1);
  const out = [];
  let r = GEO.leadR;
  for (let i = 0; i < bands - 1; i++) {
    r -= (lens[i] / total) * span;
    out.push(r - GAP_W / 2);
    r -= GAP_W;
  }
  return out;
}

function ring(g, r, w, style) {
  g.strokeStyle = style;
  g.lineWidth = w;
  g.beginPath();
  g.arc(0, 0, r, 0, TAU);
  g.stroke();
}

/** Rotating record bitmap. Returns {canvas, size}. */
export function buildRecord(L, dpr, { seed, bands, art, palette, title, artist }) {
  const size = Math.min(MAX_PX, Math.ceil(L.R * 2 * dpr));
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const pr = size / 2;
  const px = Math.max(1, pr / 700); // ~1 CSS px
  const rand = mulberry32(seed ^ 0x9e3779b9);
  g.translate(pr, pr);

  const base = g.createRadialGradient(0, 0, GEO.labelR * pr, 0, 0, pr);
  base.addColorStop(0, '#121215');
  base.addColorStop(1, '#09090b');
  g.fillStyle = base;
  g.beginPath();
  g.arc(0, 0, pr, 0, TAU);
  g.fill();

  // a handful of crisp grooves
  const n = 34;
  for (let i = 0; i <= n; i++) {
    const r = GEO.runR + ((GEO.leadR - GEO.runR) * i) / n + (rand() - 0.5) * 0.004;
    ring(g, r * pr, px * 0.8, `rgba(255,255,255,${(0.035 + rand() * 0.035).toFixed(3)})`);
  }
  // track gaps: a dark smooth band with a light edge
  for (const r of gapRadii(seed, bands)) {
    ring(g, r * pr, GAP_W * pr, '#070708');
    ring(g, (r + GAP_W / 2) * pr, px, 'rgba(255,255,255,0.13)');
  }
  // lead-in, run-out, locked groove, rim
  ring(g, GEO.leadR * pr, px, 'rgba(255,255,255,0.12)');
  ring(g, GEO.runR * pr, px, 'rgba(255,255,255,0.1)');
  ring(g, GEO.lockR * pr, px, 'rgba(255,255,255,0.08)');
  ring(g, pr - px * 1.5, px * 1.5, 'rgba(255,255,255,0.14)');

  drawLabel(g, GEO.labelR * pr, GEO.holeR * pr, { art, palette, title, artist, px });
  return { canvas: c, size };
}

/**
 * Fixed soft gloss: two broad opposite highlights on the vinyl (fading out
 * towards the label), drawn over the turning disc.
 */
export function buildGloss(L, dpr) {
  const size = Math.min(1024, Math.ceil(L.R * 2 * dpr));
  const pr = size / 2;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const cg = g.createConicGradient(0, pr, pr);
  const lobe = (a, at, s) => {
    const d = Math.atan2(Math.sin(a - at), Math.cos(a - at));
    return Math.exp(-(d * d) / (2 * s * s));
  };
  const top = (-3 * Math.PI) / 4; // upper left
  for (let i = 0; i <= 96; i++) {
    const a = (i / 96) * TAU;
    const v = 0.17 * lobe(a, top, 0.3) + 0.1 * lobe(a, top + Math.PI, 0.28);
    cg.addColorStop(i / 96, `rgba(255,255,255,${v.toFixed(4)})`);
  }
  g.fillStyle = cg;
  g.beginPath();
  g.arc(pr, pr, pr * 0.985, 0, TAU);
  g.arc(pr, pr, GEO.labelR * pr * 1.04, 0, TAU, true);
  g.fill('evenodd');
  g.globalCompositeOperation = 'destination-in';
  const rg = g.createRadialGradient(pr, pr, GEO.labelR * pr, pr, pr, pr);
  rg.addColorStop(0, 'rgba(0,0,0,0.15)');
  rg.addColorStop(0.55, 'rgba(0,0,0,1)');
  rg.addColorStop(1, 'rgba(0,0,0,0.75)');
  g.fillStyle = rg;
  g.fillRect(0, 0, size, size);
  return c;
}

/** One big soft drop shadow for the floating record (blurred once, here). */
export function buildDropShadow(L, dpr) {
  const k = 0.5; // half resolution: it is a blur anyway
  const R = L.R * dpr * k;
  const pad = R * 0.35;
  const size = Math.ceil(R * 2 + pad * 2);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.filter = `blur(${(R * 0.09).toFixed(1)}px)`;
  g.fillStyle = 'rgba(0,0,0,0.6)';
  g.beginPath();
  g.arc(size / 2, size / 2, R * 0.985, 0, TAU);
  g.fill();
  return { canvas: c, extent: size / 2 / (dpr * k) };
}

/** Spindle: a simple light dot with a small shadow. */
export function buildSpindle(L, dpr) {
  const r = L.spindleR;
  const S = r * 4;
  const c = document.createElement('canvas');
  c.width = c.height = Math.ceil(S * dpr);
  const g = c.getContext('2d');
  g.scale(dpr, dpr);
  g.filter = `blur(${(r * 0.3 * dpr).toFixed(2)}px)`;
  g.fillStyle = 'rgba(0,0,0,0.55)';
  g.beginPath();
  g.arc(S / 2, S / 2 + r * 0.3, r, 0, TAU);
  g.fill();
  g.filter = 'none';
  const mg = g.createLinearGradient(0, S / 2 - r, 0, S / 2 + r);
  mg.addColorStop(0, '#f4f4f5');
  mg.addColorStop(1, '#bdbdc2');
  g.fillStyle = mg;
  g.beginPath();
  g.arc(S / 2, S / 2, r, 0, TAU);
  g.fill();
  return { canvas: c, size: S };
}
