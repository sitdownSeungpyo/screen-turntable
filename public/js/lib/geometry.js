// Turntable geometry: screen layout, tonearm <-> groove radius <-> progress.
// DOM-free so it can be unit tested in node.
//
// Composition ("top-view close-up"): the camera looks straight down; the
// record (radius R) is cropped by the right edge (and a little by the top),
// its centre at ~68 % of the width; the tonearm pivot assembly sits on screen
// in the top-right corner, the arm parks along the right edge.

import { clamp, TAU } from './util.js';

/** Record-local geometry in units of the record radius R (a 12" LP: R = 150 mm). */
export const GEO = {
  platterR: 1.045, // platter rim (the felt mat edge peeks out to ~1.012)
  matR: 1.012,
  labelR: 0.333, // 100 mm label
  holeR: 0.026, // spindle hole
  spindleR: 0.0235,
  leadR: 0.955, // outermost music groove (progress 0)
  runR: 0.42, // last music groove (progress 1), dead wax inside
  lockR: 0.36, // locked run-out groove
  // The arm is a visualisation, not a 1:1 deck: the pivot is pulled in close
  // to the record so its whole assembly fits the top-right corner, and the
  // effective length follows from where the stylus parks (on screen, just
  // right of the record). Real 9" arms: pivotDist ~1.45, overhang ~0.1.
  pivotDist: 1.1, // spindle -> arm pivot
  pivotInsetX: 0.12, // pivot centre from the right edge
  pivotMaxAngle: 0.6, // rad: never further right than this (record far from the edge)
  restR: 1.04, // where the stylus parks, just outside the record
  restInsetX: 0.13, // parked stylus from the right edge
  restMinAngle: 0.35, // rad below the horizontal through the spindle
  // portrait (no corner to spare): the old off-screen pivot
  portraitPivotDist: 1.3,
  portraitPivotAngle: -0.6,
  portraitArmLen: 1.39,
};

export const RPM_33 = 100 / 3;
export const RPM_45 = 45;
export const rpmValue = (sel) => (Number(sel) === 45 ? RPM_45 : RPM_33);
/** Seconds per revolution: 1.8 s at 33 1/3, 1.333 s at 45. */
export const secondsPerRev = (rpm) => 60 / rpm;
/** Angular delta (rad) on the record -> playback delta in ms. */
export const scratchDeltaMs = (dAngle, rpm) => (dAngle / TAU) * secondsPerRev(rpm) * 1000;

/**
 * Compute the layout for a viewport in CSS px. All returned positions are
 * absolute CSS px.
 */
export function computeLayout(W, H) {
  const landscape = W / H >= 1.25;
  let R;
  let sx;
  let sy;
  let info;
  if (landscape) {
    // Big, cropped by the right edge and by 3.5 % of the height at the top;
    // the top-right corner is left to the tonearm pivot.
    R = Math.min(H * 0.58, W * 0.33);
    sx = W - 0.94 * R;
    sy = R - H * 0.035;
    const x = Math.max(24, W * 0.055);
    // the type may run onto the record's rim, never onto the label
    const right = sx - R * 0.42;
    info = { x, y: H * 0.12, w: Math.max(180, right - x), bottom: Math.max(24, H * 0.17), align: 'bottom' };
  } else {
    R = Math.min(W * 0.6, H * 0.34);
    sx = W * 0.58;
    sy = H - 0.98 * R;
    const x = Math.max(20, W * 0.07);
    const top = Math.max(20, H * 0.06);
    info = { x, y: top, w: W - 2 * x, h: Math.max(80, sy - R - top - 16), bottom: 0, align: 'top' };
  }
  const spindle = { x: sx, y: sy };
  let pivot;
  let armLen;
  if (landscape) {
    // pivot: on the circle pivotDist around the spindle, pivotInsetX from the right edge
    const edge = (W - sx) / R;
    const pdx = Math.min(edge - GEO.pivotInsetX, Math.cos(GEO.pivotMaxAngle) * GEO.pivotDist);
    pivot = { x: sx + pdx * R, y: sy - Math.sqrt(GEO.pivotDist * GEO.pivotDist - pdx * pdx) * R };
    // parked stylus: restR from the spindle, restInsetX from the right edge
    const phi = Math.max(GEO.restMinAngle, Math.acos(clamp((edge - GEO.restInsetX) / GEO.restR, -1, 1)));
    armLen = Math.hypot(sx + Math.cos(phi) * GEO.restR * R - pivot.x, sy + Math.sin(phi) * GEO.restR * R - pivot.y);
  } else {
    pivot = {
      x: sx + Math.cos(GEO.portraitPivotAngle) * GEO.portraitPivotDist * R,
      y: sy + Math.sin(GEO.portraitPivotAngle) * GEO.portraitPivotDist * R,
    };
    armLen = GEO.portraitArmLen * R;
  }
  const L = {
    W,
    H,
    landscape,
    R,
    // Legacy unit (old plinth height); a few hit-test radii are expressed in it.
    u: R / 0.425,
    info,
    spindle,
    platterR: GEO.platterR * R,
    matR: GEO.matR * R,
    recordR: R,
    labelR: GEO.labelR * R,
    holeR: GEO.holeR * R,
    spindleR: GEO.spindleR * R,
    leadR: GEO.leadR * R,
    runR: GEO.runR * R,
    lockR: GEO.lockR * R,
    pivot,
    armLen,
    // Focal point of the "lens": the left half of the record, near the label.
    focus: { x: sx - 0.15 * R, y: sy },
  };
  L.pivotDist = Math.hypot(spindle.x - pivot.x, spindle.y - pivot.y);
  L.spindleAngle = Math.atan2(spindle.y - pivot.y, spindle.x - pivot.x);
  L.thetaLead = armAngleForRadius(L.leadR, L);
  L.thetaRun = armAngleForRadius(L.runR, L);
  L.thetaEdge = armAngleForRadius(L.recordR, L);
  L.thetaRest = armAngleForRadius(GEO.restR * R, L);
  L.thetaMin = L.thetaRest - 0.03;
  L.thetaMax = L.thetaRun + 0.06;
  L.stylusRest = stylusPos(L.thetaRest, L, { x: 0, y: 0 });
  return L;
}

/** Groove radius for track progress 0..1 (linear: constant groove pitch). */
export function radiusForProgress(p, L) {
  return L.leadR - clamp(p, 0, 1) * (L.leadR - L.runR);
}

/** Inverse of radiusForProgress, clamped to 0..1. */
export function progressForRadius(r, L) {
  return clamp((L.leadR - r) / (L.leadR - L.runR), 0, 1);
}

/** Tonearm angle (rad, screen coords) placing the stylus on groove radius r. */
export function armAngleForRadius(r, L) {
  const a = L.armLen;
  const d = L.pivotDist;
  const c = clamp((a * a + d * d - r * r) / (2 * a * d), -1, 1);
  return L.spindleAngle - Math.acos(c);
}

export function armAngleForProgress(p, L) {
  return armAngleForRadius(radiusForProgress(p, L), L);
}

export function stylusPos(theta, L, out) {
  out.x = L.pivot.x + Math.cos(theta) * L.armLen;
  out.y = L.pivot.y + Math.sin(theta) * L.armLen;
  return out;
}

/** Distance from spindle to the stylus for a given arm angle. */
export function radiusForArmAngle(theta, L) {
  const sx = L.pivot.x + Math.cos(theta) * L.armLen;
  const sy = L.pivot.y + Math.sin(theta) * L.armLen;
  return Math.hypot(sx - L.spindle.x, sy - L.spindle.y);
}

/** Where a stylus at radius r lands: 'record' (music area incl. lead-in edge) or 'off'. */
export function dropZone(r, L) {
  if (r <= L.recordR * 1.01 && r >= L.runR * 0.92) return 'record';
  return 'off';
}

/** Track position (ms) for a stylus dropped at radius r. */
export function positionForRadius(r, L, durationMs) {
  return Math.round(progressForRadius(r, L) * durationMs);
}
