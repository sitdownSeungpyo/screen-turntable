// Fling-vs-scratch gesture classification. DOM-free.
//
// A fling is a fast, mostly straight swipe. A scratch is the record being
// dragged around the spindle (circular / back-and-forth). Straightness and the
// total change of heading separate the two: a straight swipe keeps its heading
// even when it passes close to the spindle, while any circular stroke turns.

import { wrapAngle } from './util.js';

export const FLING = {
  minSpeed: 1.2, // px/ms, whole-gesture average
  minEndSpeed: 0.6, // px/ms over the last ~90 ms (user did not stop before release)
  minDispFrac: 0.25, // of record radius
  maxDuration: 450, // ms
  minStraightness: 0.85, // displacement / path length
  maxHeading: 0.6, // rad, total absolute heading change
  minHoriz: 0.6, // |dx| >= minHoriz * |dy|
};

/** A hand resting on the spinning record: press and keep still this long and the record stops (playback pauses). */
export const HOLD = {
  ms: 220, // still time after the press
  tolPx: 6, // max distance from the press point while waiting
};

/**
 * samples: [{t, x, y}] in chronological order (ms, px).
 * center: {x, y} spindle (only used for the reported angular sweep).
 */
export function analyzeGesture(samples, center) {
  const n = samples.length;
  const out = {
    dx: 0, dy: 0, disp: 0, dur: 0, pathLen: 0, straightness: 1,
    heading: 0, speed: 0, endSpeed: 0, sweep: 0,
  };
  if (n < 2) return out;
  const a = samples[0];
  const b = samples[n - 1];
  out.dx = b.x - a.x;
  out.dy = b.y - a.y;
  out.disp = Math.hypot(out.dx, out.dy);
  out.dur = Math.max(1, b.t - a.t);

  let path = 0;
  for (let i = 1; i < n; i++) path += Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y);
  out.pathLen = path;
  out.straightness = path > 0 ? out.disp / path : 1;

  // Heading change over a resampled polyline (ignores sub-6px jitter).
  const step = 6;
  let px = a.x;
  let py = a.y;
  let lastHeading = null;
  let heading = 0;
  for (let i = 1; i < n; i++) {
    const s = samples[i];
    const ddx = s.x - px;
    const ddy = s.y - py;
    if (ddx * ddx + ddy * ddy < step * step) continue;
    const h = Math.atan2(ddy, ddx);
    if (lastHeading !== null) heading += Math.abs(wrapAngle(h - lastHeading));
    lastHeading = h;
    px = s.x;
    py = s.y;
  }
  out.heading = heading;
  out.speed = out.disp / out.dur;

  // Speed over the last ~90 ms.
  let k = n - 1;
  while (k > 0 && b.t - samples[k - 1].t <= 90) k--;
  if (k === n - 1 && k > 0) k = n - 2;
  const e = samples[k];
  out.endSpeed = Math.hypot(b.x - e.x, b.y - e.y) / Math.max(1, b.t - e.t);

  if (center) {
    let sweep = 0;
    let prev = Math.atan2(a.y - center.y, a.x - center.x);
    for (let i = 1; i < n; i++) {
      const ang = Math.atan2(samples[i].y - center.y, samples[i].x - center.x);
      sweep += wrapAngle(ang - prev);
      prev = ang;
    }
    out.sweep = sweep;
  }
  return out;
}

/**
 * Returns {type: 'fling'|'scratch'|'tap', direction: 'next'|'prev'|null, stats}.
 * Swipe left = next, swipe right = previous.
 */
export function classifyGesture(samples, center, recordR, cfg = FLING) {
  const g = analyzeGesture(samples, center);
  if (g.pathLen < 4) return { type: 'tap', direction: null, stats: g };
  const fling =
    g.dur <= cfg.maxDuration &&
    g.speed >= cfg.minSpeed &&
    g.endSpeed >= cfg.minEndSpeed &&
    g.disp >= cfg.minDispFrac * recordR &&
    g.straightness >= cfg.minStraightness &&
    g.heading <= cfg.maxHeading &&
    Math.abs(g.dx) >= cfg.minHoriz * Math.abs(g.dy);
  if (fling) return { type: 'fling', direction: g.dx < 0 ? 'next' : 'prev', stats: g };
  return { type: 'scratch', direction: null, stats: g };
}

/**
 * During a drag: can this gesture still turn into a fling? While true the
 * scratch seeks are held back so a fling never sends a stray seek.
 */
export function mayStillFling(samples, cfg = FLING) {
  const n = samples.length;
  if (n < 2) return true;
  const g = analyzeGesture(samples, null);
  if (g.dur > cfg.maxDuration) return false;
  if (g.pathLen > 20 && (g.straightness < cfg.minStraightness * 0.95 || g.heading > cfg.maxHeading * 1.2)) return false;
  return true;
}

/** Has the pointer stayed within cfg.tolPx of where it went down? (A hold, not a scratch or fling.) */
export function isStill(samples, cfg = HOLD) {
  const n = samples.length;
  if (n < 2) return true;
  const a = samples[0];
  const max2 = cfg.tolPx * cfg.tolPx;
  for (let i = 1; i < n; i++) {
    const dx = samples[i].x - a.x;
    const dy = samples[i].y - a.y;
    if (dx * dx + dy * dy > max2) return false;
  }
  return true;
}
