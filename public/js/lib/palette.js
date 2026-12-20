// Album-art palette extraction: k-means (k=5) on a 48x48 downscale.
// The k-means / picking logic is DOM-free; only paletteFromImage touches canvas.

import { clamp, mulberry32, rgbToHsl, hslToRgb, hashString } from './util.js';

export const DEFAULT_PALETTE = Object.freeze({
  dominant: [205, 146, 82],
  accent1: [168, 82, 52],
  accent2: [232, 196, 138],
});

const SAMPLE = 48;

/**
 * points: Float32Array of r,g,b triples (n points). Deterministic k-means++.
 * Returns [{color:[r,g,b], count}] sorted by count desc.
 */
export function kmeans(points, n, k = 5, iterations = 12, seed = 7) {
  if (n === 0) return [];
  k = Math.min(k, n);
  const rand = mulberry32(seed);
  const cent = new Float32Array(k * 3);
  const dist = new Float32Array(n);
  // k-means++ seeding
  let first = Math.floor(rand() * n);
  cent[0] = points[first * 3];
  cent[1] = points[first * 3 + 1];
  cent[2] = points[first * 3 + 2];
  for (let c = 1; c < k; c++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      let best = Infinity;
      for (let j = 0; j < c; j++) {
        const dr = points[i * 3] - cent[j * 3];
        const dg = points[i * 3 + 1] - cent[j * 3 + 1];
        const db = points[i * 3 + 2] - cent[j * 3 + 2];
        const d = dr * dr + dg * dg + db * db;
        if (d < best) best = d;
      }
      dist[i] = best;
      sum += best;
    }
    let pick = rand() * sum;
    let idx = 0;
    for (; idx < n - 1; idx++) {
      pick -= dist[idx];
      if (pick <= 0) break;
    }
    cent[c * 3] = points[idx * 3];
    cent[c * 3 + 1] = points[idx * 3 + 1];
    cent[c * 3 + 2] = points[idx * 3 + 2];
  }
  const assign = new Int32Array(n);
  const acc = new Float64Array(k * 4);
  for (let it = 0; it < iterations; it++) {
    acc.fill(0);
    let moved = 0;
    for (let i = 0; i < n; i++) {
      let best = Infinity;
      let bj = 0;
      for (let j = 0; j < k; j++) {
        const dr = points[i * 3] - cent[j * 3];
        const dg = points[i * 3 + 1] - cent[j * 3 + 1];
        const db = points[i * 3 + 2] - cent[j * 3 + 2];
        const d = dr * dr + dg * dg + db * db;
        if (d < best) {
          best = d;
          bj = j;
        }
      }
      if (assign[i] !== bj) moved++;
      assign[i] = bj;
      acc[bj * 4] += points[i * 3];
      acc[bj * 4 + 1] += points[i * 3 + 1];
      acc[bj * 4 + 2] += points[i * 3 + 2];
      acc[bj * 4 + 3] += 1;
    }
    for (let j = 0; j < k; j++) {
      const c = acc[j * 4 + 3];
      if (c > 0) {
        cent[j * 3] = acc[j * 4] / c;
        cent[j * 3 + 1] = acc[j * 4 + 1] / c;
        cent[j * 3 + 2] = acc[j * 4 + 2] / c;
      }
    }
    if (it > 0 && moved === 0) break;
  }
  const res = [];
  for (let j = 0; j < k; j++) {
    const count = acc[j * 4 + 3];
    if (count > 0) res.push({ color: [cent[j * 3], cent[j * 3 + 1], cent[j * 3 + 2]], count });
  }
  res.sort((a, b) => b.count - a.count);
  return res;
}

function isNearBlackOrWhite(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max < 30) return true; // near black
  if (min > 225 && max - min < 30) return true; // near white
  return false;
}

/** Lift/limit lightness so the colour glows on a dark background. */
export function ensureVisible(c) {
  const [h, s, l] = rgbToHsl(c[0], c[1], c[2]);
  return hslToRgb(h, Math.min(s, 0.82), clamp(l, 0.5, 0.72));
}

function colorDist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function sat(c) {
  return rgbToHsl(c[0], c[1], c[2])[1];
}

/**
 * rgba: Uint8ClampedArray / array of RGBA bytes.
 * Returns {dominant, accent1, accent2, swatches} (rgb arrays 0..255).
 */
export function extractPalette(rgba) {
  const total = Math.floor(rgba.length / 4);
  const pts = new Float32Array(total * 3);
  let n = 0;
  for (let i = 0; i < total; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const a = rgba[i * 4 + 3];
    if (a < 128 || isNearBlackOrWhite(r, g, b)) continue;
    pts[n * 3] = r;
    pts[n * 3 + 1] = g;
    pts[n * 3 + 2] = b;
    n++;
  }
  // Mostly black/white art: fall back to all opaque pixels.
  if (n < total * 0.05) {
    n = 0;
    for (let i = 0; i < total; i++) {
      if (rgba[i * 4 + 3] < 128) continue;
      pts[n * 3] = rgba[i * 4];
      pts[n * 3 + 1] = rgba[i * 4 + 1];
      pts[n * 3 + 2] = rgba[i * 4 + 2];
      n++;
    }
  }
  const clusters = kmeans(pts, n, 5);
  if (!clusters.length) return { ...clonePalette(DEFAULT_PALETTE), swatches: [] };

  const scored = clusters.map((c) => ({ ...c, s: sat(c.color) }));
  scored.sort((a, b) => b.count * (0.35 + b.s) - a.count * (0.35 + a.s));
  const dominantRaw = scored[0].color;
  const chosen = [dominantRaw];
  const rest = scored.slice(1);
  while (chosen.length < 3 && rest.length) {
    let bestI = -1;
    let bestScore = -1;
    for (let i = 0; i < rest.length; i++) {
      const c = rest[i];
      const minD = Math.min(...chosen.map((x) => colorDist(x, c.color)));
      if (minD < 40) continue; // near-duplicate of an already chosen colour
      const score = Math.sqrt(c.count) * (0.3 + c.s);
      if (score > bestScore) {
        bestScore = score;
        bestI = i;
      }
    }
    if (bestI < 0) break;
    chosen.push(rest[bestI].color);
    rest.splice(bestI, 1);
  }
  // Grey art: give it a gentle warm accent instead of three greys.
  const [h, s, l] = rgbToHsl(dominantRaw[0], dominantRaw[1], dominantRaw[2]);
  while (chosen.length < 3) chosen.push(hslToRgb(h + (chosen.length === 1 ? 0.08 : -0.08), Math.max(s, 0.35), l));
  if (chosen.every((c) => sat(c) < 0.1)) {
    chosen[1] = DEFAULT_PALETTE.accent1.slice();
    chosen[2] = DEFAULT_PALETTE.accent2.slice();
  }
  return {
    dominant: ensureVisible(chosen[0]),
    accent1: ensureVisible(chosen[1]),
    accent2: ensureVisible(chosen[2]),
    swatches: clusters.map((c) => c.color.map(Math.round)),
  };
}

export function clonePalette(p) {
  return { dominant: p.dominant.slice(), accent1: p.accent1.slice(), accent2: p.accent2.slice() };
}

/** Palette for a track without art: derived from the title hash. */
export function paletteFromText(text) {
  const h = (hashString(text || '') % 360) / 360;
  return {
    dominant: hslToRgb(h, 0.5, 0.58),
    accent1: hslToRgb(h + 0.07, 0.55, 0.5),
    accent2: hslToRgb(h - 0.09, 0.45, 0.66),
  };
}

/** Browser only: palette from a loaded, same-origin image. */
export function paletteFromImage(img) {
  const c = document.createElement('canvas');
  c.width = SAMPLE;
  c.height = SAMPLE;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, SAMPLE, SAMPLE);
  const data = ctx.getImageData(0, 0, SAMPLE, SAMPLE).data;
  return extractPalette(data);
}
