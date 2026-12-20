// Tonearm, top-down, in the idiom of current belt-drive decks (Pro-Ject
// Debut / Rega Planar): a straight satin-aluminium tube with an offset
// headshell, a graphite counterweight with a knurled ring behind the pivot,
// a round bearing housing on a small graphite arm board with a cue lever,
// and an arm rest post with a clip. The cartridge body takes one accent
// colour from the album palette.
//
// Cheap by construction: everything is drawn once per layout (the cartridge
// once per palette) into sprites. Static parts (arm board, bearing housing,
// cue lever, rest post) are drawn in place; the arm (tube, counterweight,
// headshell) lives in its own frame (origin = pivot, +x towards the stylus)
// and is only rotated per frame; its soft shadow is two pre-blurred
// silhouettes cross-faded by lift. The stylus tip is exactly
// pivot + armLen * dir(theta) (geometry.js).

import { clamp, mulberry32, rgbToHsl, hslToRgb, rgbCss } from '../lib/util.js';

const TAU = Math.PI * 2;
const LIGHT = -2.3; // rad, direction towards the light (upper left), as the record gloss

// Sizes in units of the record radius R.
const K = {
  offset: 0.42, // headshell offset angle (rad), towards the spindle side (+y)
  tubeW: 0.03,
  plateLen: 0.21, // headshell plate, from its back (tube joint) to its front
  plateFront: 0.004, // plate front edge ahead of the stylus
  plateW: 0.05,
  cartBack: 0.105, // cartridge body behind the stylus
  cartFront: 0.032, // ... and ahead of it (the coloured nose)
  cartW: 0.068,
  liftLen: 0.075, // finger lift
  liftW: 0.014,
  bossBack: 0.05, // graphite arm boss over the bearing
  bossFront: 0.085,
  bossW: 0.046,
  stubW: 0.02,
  cwFront: 0.068, // counterweight, distance behind the pivot
  cwLen: 0.125,
  cwW: 0.08,
  knurl: 0.026,
  housingR: 0.058, // bearing housing
  capR: 0.024,
  boardR: 0.118, // arm board (graphite disc), centred a little away from the record
  boardShift: 0.045,
  leverAngle: -2.55, // cue lever on the board, rear-left of the pivot (as on a Debut)
  leverAt: 0.082,
  leverLen: 0.085,
  restAt: 0.95, // rest post along the tube: near its front end, where it clears the record
  restR: 0.033,
};

/** All parts in CSS px. Arm parts are in the arm frame (pivot 0,0; stylus armLen,0). */
function geo(L) {
  const R = L.R;
  const A = L.armLen;
  const ux = Math.cos(K.offset);
  const uy = Math.sin(K.offset);
  // tube end = headshell back
  const back = K.plateLen - K.plateFront - 0.012;
  const bx = A - ux * back * R;
  const by = -uy * back * R;
  const mid = (K.plateLen / 2 - K.plateFront) * R;
  return {
    R,
    A,
    ux,
    uy,
    bx,
    by,
    tubeAng: Math.atan2(by, bx),
    tubeLen: Math.hypot(bx, by),
    // headshell plate centre (hit testing)
    hx: A - ux * mid,
    hy: -uy * mid,
  };
}

// ---- small drawing helpers ------------------------------------------------

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

function rrect(g, x, y, w, h, r) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

/** One device pixel in the current (scaled, rotated) user space. */
function devPx(g) {
  const t = g.getTransform();
  return 1 / (Math.hypot(t.a, t.b) || 1);
}

function disc(g, x, y, r) {
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
}

/** Cylinder shading across a part lying along +x, width w centred on y=0; the lit side is +y. */
function cylinder(g, w, stops) {
  const lg = g.createLinearGradient(0, w / 2, 0, -w / 2);
  for (const [t, c] of stops) lg.addColorStop(t, c);
  return lg;
}

const ALU = [
  [0, '#cdced2'],
  [0.12, '#f2f2f4'],
  [0.26, '#dcdde1'],
  [0.55, '#b6b8be'],
  [0.86, '#8a8d94'],
  [1, '#72757c'],
];
// flat plate: even satin face, bevelled edges
const PLATE = [
  [0, '#c4c5ca'],
  [0.09, '#eeeef0'],
  [0.22, '#dcdde1'],
  [0.78, '#cdcfd3'],
  [0.92, '#a2a5ab'],
  [1, '#7a7d84'],
];
const GRAPHITE = [
  [0, '#55575e'],
  [0.18, '#3b3d43'],
  [0.6, '#26272c'],
  [1, '#17181b'],
];

/** Satin aluminium disc seen from above: soft radial "brushed" sheen (conic), light from the upper left. */
function aluDisc(g, x, y, r) {
  const cg = g.createConicGradient(LIGHT, x, y);
  const lobe = (a) => 0.5 + 0.5 * Math.cos(2 * a);
  for (let i = 0; i <= 32; i++) {
    const a = (i / 32) * TAU;
    const v = Math.round(176 + 52 * lobe(a) * (0.75 + 0.25 * Math.cos(a)));
    cg.addColorStop(i / 32, `rgb(${v},${v + 1},${v + 4})`);
  }
  g.fillStyle = cg;
  disc(g, x, y, r);
  g.fill();
  // crisp rim: light upper left, dark lower right
  const rg = g.createLinearGradient(x - r * 0.7, y - r * 0.7, x + r * 0.7, y + r * 0.7);
  rg.addColorStop(0, 'rgba(255,255,255,0.85)');
  rg.addColorStop(0.5, 'rgba(255,255,255,0.1)');
  rg.addColorStop(1, 'rgba(0,0,0,0.45)');
  g.strokeStyle = rg;
  g.lineWidth = Math.max(1, r * 0.06);
  disc(g, x, y, r - g.lineWidth / 2);
  g.stroke();
}

function graphiteDisc(g, x, y, r) {
  const lg = g.createLinearGradient(x - r, y - r, x + r, y + r);
  lg.addColorStop(0, '#3c3e44');
  lg.addColorStop(1, '#1d1e22');
  g.fillStyle = lg;
  disc(g, x, y, r);
  g.fill();
  const rg = g.createLinearGradient(x - r * 0.7, y - r * 0.7, x + r * 0.7, y + r * 0.7);
  rg.addColorStop(0, 'rgba(255,255,255,0.32)');
  rg.addColorStop(0.45, 'rgba(255,255,255,0.04)');
  rg.addColorStop(1, 'rgba(0,0,0,0.35)');
  g.strokeStyle = rg;
  g.lineWidth = Math.max(1, r * 0.035);
  disc(g, x, y, r - g.lineWidth / 2);
  g.stroke();
}

/** Accent for the cartridge body: the most colourful album colour, tamed. */
export function armAccent(palette) {
  let best = null;
  let score = -1;
  for (const k of ['accent1', 'accent2', 'dominant']) {
    const c = palette && palette[k];
    if (!c) continue;
    const [h, s, l] = rgbToHsl(c[0], c[1], c[2]);
    const sc = s * (1 - Math.abs(l - 0.5) * 1.3);
    if (sc > score) {
      score = sc;
      best = [h, s, l];
    }
  }
  if (!best || best[1] < 0.14) return [196, 62, 52]; // greyscale cover: a refined cartridge red
  return hslToRgb(best[0], clamp(best[1], 0.45, 0.78), clamp(best[2], 0.44, 0.56));
}

// ---- the arm (rotating) ---------------------------------------------------

/**
 * Paint the arm in its frame. shaded=false paints a flat silhouette in the
 * current fillStyle (for the shadows).
 */
function paintArm(g, a, shaded, accent) {
  const { R } = a;
  const tw = K.tubeW * R;
  // --- along the tube: counterweight, stub, tube, boss
  g.save();
  g.rotate(a.tubeAng);
  const cw0 = -K.cwFront * R;
  const cw1 = -(K.cwFront + K.cwLen) * R;
  const cww = K.cwW * R;
  // stub between boss and counterweight
  if (shaded) g.fillStyle = cylinder(g, K.stubW * R, ALU);
  g.fillRect(cw0 - 0.01 * R, (-K.stubW * R) / 2, -cw0 + 0.01 * R, K.stubW * R);
  // counterweight body
  if (shaded) g.fillStyle = cylinder(g, cww, GRAPHITE);
  rrect(g, cw1, -cww / 2, cw0 - cw1, cww, 0.014 * R);
  g.fill();
  if (shaded) {
    // knurled ring at its front: aluminium band with fine cross ridges
    const kx = cw0 - K.knurl * R - 0.012 * R;
    const kw = K.knurl * R;
    const kh = cww * 1.04;
    g.save();
    rrect(g, kx, -kh / 2, kw, kh, 0.006 * R);
    g.clip();
    g.fillStyle = cylinder(g, kh, ALU);
    g.fillRect(kx, -kh / 2, kw, kh);
    const step = Math.max(2, 0.0055 * R);
    g.lineWidth = Math.max(0.6, step * 0.38);
    for (let x = kx + step / 2; x < kx + kw; x += step) {
      g.strokeStyle = 'rgba(30,32,36,0.32)';
      g.beginPath();
      g.moveTo(x, -kh / 2);
      g.lineTo(x, kh / 2);
      g.stroke();
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.beginPath();
      g.moveTo(x + g.lineWidth, -kh / 2);
      g.lineTo(x + g.lineWidth, kh / 2);
      g.stroke();
    }
    g.restore();
    // end face rim and a soft specular line along the lit side
    g.fillStyle = 'rgba(255,255,255,0.16)';
    g.fillRect(cw1 + 0.006 * R, cww / 2 - Math.max(1, 0.006 * R) - 0.006 * R, cw0 - cw1 - 0.012 * R, Math.max(1, 0.004 * R));
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.fillRect(cw1 + 0.004 * R, -cww / 2 + 0.004 * R, Math.max(1, 0.004 * R), cww - 0.008 * R);
  }
  // tube: satin aluminium, brushed along its length, crisp 1px specular edge
  const tl = a.tubeLen;
  if (shaded) g.fillStyle = cylinder(g, tw, ALU);
  rrect(g, 0, -tw / 2, tl, tw, tw * 0.2);
  g.fill();
  if (shaded) {
    g.save();
    rrect(g, 0, -tw / 2, tl, tw, tw * 0.2);
    g.clip();
    const rnd = mulberry32(31);
    g.lineWidth = Math.max(0.5, tw * 0.03);
    for (let i = 0; i < 26; i++) {
      const y = (rnd() - 0.5) * tw * 0.95;
      const x0 = rnd() * tl * 0.3;
      const x1 = tl - rnd() * tl * 0.3;
      g.strokeStyle = rnd() < 0.5 ? `rgba(255,255,255,${(0.05 + rnd() * 0.08).toFixed(3)})` : `rgba(60,62,68,${(0.04 + rnd() * 0.06).toFixed(3)})`;
      g.beginPath();
      g.moveTo(x0, y);
      g.lineTo(x1, y);
      g.stroke();
    }
    g.restore();
    const px = devPx(g);
    g.fillStyle = 'rgba(255,255,255,0.95)';
    g.fillRect(tw * 0.3, tw / 2 - tw * 0.14, tl - tw * 0.6, px);
    g.fillStyle = 'rgba(40,42,48,0.5)';
    g.fillRect(tw * 0.3, -tw / 2 + px * 0.5, tl - tw * 0.6, px);
  }
  // graphite boss over the bearing where the tube enters
  const bw = K.bossW * R;
  if (shaded) g.fillStyle = cylinder(g, bw, GRAPHITE);
  rrect(g, -K.bossBack * R, -bw / 2, (K.bossBack + K.bossFront) * R, bw, bw * 0.28);
  g.fill();
  if (shaded) {
    // aluminium collar where the tube leaves the boss
    g.fillStyle = cylinder(g, tw * 1.25, ALU);
    rrect(g, K.bossFront * R - 0.004 * R, -tw * 0.625, 0.016 * R, tw * 1.25, 0.004 * R);
    g.fill();
  }
  g.restore();

  // --- headshell: frame at the stylus, rotated by the offset angle
  g.save();
  g.translate(a.A, 0);
  g.rotate(K.offset);
  const pw = K.plateW * R;
  const pf = K.plateFront * R;
  const pb = pf - K.plateLen * R;
  const cw = K.cartW * R;
  // finger lift: slim aluminium tab off the outer (-y) side, rounded tip
  const lx = pf - 0.05 * R;
  const ldx = 0.34;
  const ldy = -0.94;
  const ll = K.liftLen * R;
  const lwid = K.liftW * R;
  g.save();
  g.translate(lx, -pw * 0.3);
  g.rotate(Math.atan2(ldy, ldx));
  if (shaded) g.fillStyle = cylinder(g, lwid, ALU);
  rrect(g, 0, -lwid / 2, ll, lwid, lwid / 2);
  g.fill();
  disc(g, ll - lwid * 0.2, 0, lwid * 0.72);
  g.fill();
  g.restore();
  // cartridge body (album accent), its coloured nose ahead of the plate
  const cx0 = -K.cartBack * R;
  const cx1 = K.cartFront * R;
  if (shaded) {
    const c = accent;
    const hi = [Math.min(255, c[0] * 1.25 + 30), Math.min(255, c[1] * 1.25 + 30), Math.min(255, c[2] * 1.25 + 30)];
    g.fillStyle = cylinder(g, cw, [
      [0, rgbCss(hi)],
      [0.35, rgbCss(c)],
      [1, rgbCss([c[0] * 0.55, c[1] * 0.55, c[2] * 0.55])],
    ]);
  }
  rrect(g, cx0, -cw / 2, cx1 - cx0, cw, 0.012 * R);
  g.fill();
  if (shaded) {
    // stylus guard / cantilever housing: a dark lip at the very front
    g.fillStyle = 'rgba(14,14,16,0.82)';
    rrect(g, cx1 - 0.012 * R, -cw * 0.26, 0.012 * R, cw * 0.52, 0.004 * R);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.45)';
    g.fillRect(pf, cw / 2 - Math.max(1, 0.004 * R) - 0.003 * R, cx1 - pf - 0.014 * R, Math.max(1, 0.003 * R));
  }
  // headshell plate: tapers from the tube joint to the cartridge
  const bwid = K.tubeW * R * 1.15;
  g.beginPath();
  g.moveTo(pb, -bwid / 2);
  g.bezierCurveTo(pb + 0.06 * R, -bwid / 2, pb + 0.07 * R, -pw / 2, pb + 0.1 * R, -pw / 2);
  g.lineTo(pf - 0.01 * R, -pw / 2);
  g.quadraticCurveTo(pf, -pw / 2, pf, -pw / 2 + 0.01 * R);
  g.lineTo(pf, pw / 2 - 0.01 * R);
  g.quadraticCurveTo(pf, pw / 2, pf - 0.01 * R, pw / 2);
  g.lineTo(pb + 0.1 * R, pw / 2);
  g.bezierCurveTo(pb + 0.07 * R, pw / 2, pb + 0.06 * R, bwid / 2, pb, bwid / 2);
  g.quadraticCurveTo(pb - bwid * 0.35, 0, pb, -bwid / 2);
  g.closePath();
  if (shaded) g.fillStyle = cylinder(g, pw, PLATE);
  g.fill();
  if (shaded) {
    const px = devPx(g);
    g.save();
    g.clip();
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.fillRect(pb + 0.1 * R, pw / 2 - 0.006 * R, pf - pb - 0.12 * R, px);
    g.restore();
    // cartridge mounting screws (half-inch mount)
    for (const sx of [-0.022, -0.08]) {
      const x = sx * R;
      const r = 0.0085 * R;
      g.fillStyle = 'rgba(20,21,24,0.85)';
      disc(g, x, 0, r);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,0.55)';
      disc(g, x - r * 0.25, r * 0.25, r * 0.4);
      g.fill();
    }
  }
  g.restore();
}

// ---- static parts (arm board, housing, cue lever, rest post) ---------------

function boardCentre(L) {
  const p = L.pivot;
  const dx = p.x - L.spindle.x;
  const dy = p.y - L.spindle.y;
  const d = Math.hypot(dx, dy) || 1;
  return { x: p.x + (dx / d) * K.boardShift * L.R, y: p.y + (dy / d) * K.boardShift * L.R };
}

function leverPts(L) {
  const p = L.pivot;
  const R = L.R;
  const a = K.leverAngle;
  const bx = p.x + Math.cos(a) * K.leverAt * R;
  const by = p.y + Math.sin(a) * K.leverAt * R;
  const la = a - 0.25;
  return { bx, by, ex: bx + Math.cos(la) * K.leverLen * R, ey: by + Math.sin(la) * K.leverLen * R };
}

/** Rest post: where the tube lies at thetaRest, and the tube direction there. */
function restPost(L, a) {
  const ang = L.thetaRest + a.tubeAng;
  const d = a.tubeLen * K.restAt;
  return { x: L.pivot.x + Math.cos(ang) * d, y: L.pivot.y + Math.sin(ang) * d, ang };
}

/** Paint the static parts in world coordinates (silhouette when !shaded). */
function paintBase(g, L, a, shaded) {
  const R = L.R;
  const p = L.pivot;
  const bc = boardCentre(L);
  // arm board
  if (shaded) graphiteDisc(g, bc.x, bc.y, K.boardR * R);
  else {
    disc(g, bc.x, bc.y, K.boardR * R);
    g.fill();
  }
  // cue lever: aluminium bar with a round knob, on a small graphite boss
  const lv = leverPts(L);
  const lw = 0.016 * R;
  g.save();
  g.translate(lv.bx, lv.by);
  g.rotate(Math.atan2(lv.ey - lv.by, lv.ex - lv.bx));
  const len = Math.hypot(lv.ex - lv.bx, lv.ey - lv.by);
  if (shaded) g.fillStyle = cylinder(g, lw, ALU);
  rrect(g, 0, -lw / 2, len, lw, lw / 2);
  g.fill();
  g.restore();
  if (shaded) {
    aluDisc(g, lv.ex, lv.ey, 0.017 * R);
    graphiteDisc(g, lv.bx, lv.by, 0.02 * R);
  } else {
    disc(g, lv.ex, lv.ey, 0.017 * R);
    g.fill();
    disc(g, lv.bx, lv.by, 0.02 * R);
    g.fill();
  }
  // bearing housing
  if (shaded) {
    // contact shadow on the board
    g.fillStyle = 'rgba(0,0,0,0.35)';
    disc(g, p.x + 0.004 * R, p.y + 0.008 * R, K.housingR * R * 1.04);
    g.fill();
    aluDisc(g, p.x, p.y, K.housingR * R);
    // machined step ring
    g.strokeStyle = 'rgba(70,72,78,0.35)';
    g.lineWidth = Math.max(1, 0.003 * R);
    disc(g, p.x, p.y, K.housingR * R * 0.78);
    g.stroke();
  } else {
    disc(g, p.x, p.y, K.housingR * R);
    g.fill();
  }
  // rest post with its clip
  const rp = restPost(L, a);
  if (shaded) graphiteDisc(g, rp.x, rp.y, K.restR * R);
  else {
    disc(g, rp.x, rp.y, K.restR * R);
    g.fill();
  }
  g.save();
  g.translate(rp.x, rp.y);
  g.rotate(rp.ang);
  const tw = K.tubeW * R;
  if (shaded) {
    // rubber cradle the tube lies in
    g.fillStyle = '#111214';
    rrect(g, -0.02 * R, -tw * 0.55, 0.04 * R, tw * 1.1, 0.006 * R);
    g.fill();
  }
  // clip: two aluminium prongs either side of the tube
  for (const s of [-1, 1]) {
    const y = s * (tw / 2 + 0.008 * R);
    if (shaded) g.fillStyle = cylinder(g, 0.011 * R, ALU);
    rrect(g, -0.018 * R, y - 0.0055 * R, 0.036 * R, 0.011 * R, 0.0055 * R);
    g.fill();
  }
  g.restore();
}

/** Bearing cap: drawn over the arm. */
function paintCap(g, x, y, R) {
  g.fillStyle = 'rgba(0,0,0,0.35)';
  disc(g, x + 0.002 * R, y + 0.005 * R, K.capR * R);
  g.fill();
  aluDisc(g, x, y, K.capR * R);
  g.fillStyle = 'rgba(30,31,35,0.75)';
  disc(g, x, y, K.capR * R * 0.28);
  g.fill();
}

// ---- sprites ---------------------------------------------------------------

function armBox(a) {
  const R = a.R;
  const pad = 0.07 * R;
  const x0 = -(K.cwFront + K.cwLen) * R - pad;
  const y0 = -0.16 * R - pad;
  return { x0, y0, w: a.A + 0.1 * R + pad - x0, h: 0.28 * R + pad * 2 };
}

function makeArm(a, box, dpr, k, blur, shaded, accent) {
  const c = canvas(box.w * dpr * k, box.h * dpr * k);
  const g = c.getContext('2d');
  g.scale(dpr * k, dpr * k);
  g.translate(-box.x0, -box.y0);
  if (blur) g.filter = `blur(${(blur * dpr * k).toFixed(2)}px)`;
  g.fillStyle = '#000';
  paintArm(g, a, shaded, accent);
  return c;
}

/** Build all tonearm sprites for this layout; palette sets the cartridge accent. */
export function buildTonearm(L, dpr, palette) {
  const a = geo(L);
  const R = L.R;
  const box = armBox(a);
  // static parts: one sprite covering the arm board and the rest post
  const rp = restPost(L, a);
  const m = 0.2 * R;
  const bx0 = Math.min(L.pivot.x, rp.x) - m;
  const by0 = Math.min(L.pivot.y, rp.y) - m;
  const bw = Math.max(L.pivot.x, rp.x) + m - bx0;
  const bh = Math.max(L.pivot.y, rp.y) + m - by0;
  const makeBase = (shaded, blur, k) => {
    const c = canvas(bw * dpr * k, bh * dpr * k);
    const g = c.getContext('2d');
    g.scale(dpr * k, dpr * k);
    g.translate(-bx0, -by0);
    if (blur) g.filter = `blur(${(blur * dpr * k).toFixed(2)}px)`;
    g.fillStyle = '#000';
    paintBase(g, L, a, shaded);
    return c;
  };
  const cs = Math.ceil(K.capR * R * 2.6);
  const cap = canvas(cs * dpr, cs * dpr);
  const cg = cap.getContext('2d');
  cg.scale(dpr, dpr);
  paintCap(cg, cs / 2, cs / 2, R);
  return {
    a,
    box,
    dpr,
    arm: makeArm(a, box, dpr, 1, 0, true, armAccent(palette)),
    shadowLo: makeArm(a, box, dpr, 0.5, 0.008 * R, false),
    shadowHi: makeArm(a, box, dpr, 0.5, 0.03 * R, false),
    base: { canvas: makeBase(true, 0, 1), x: bx0, y: by0, w: bw, h: bh },
    baseShadow: { canvas: makeBase(false, 0.014 * R, 0.5), x: bx0, y: by0, w: bw, h: bh },
    cap: { canvas: cap, size: cs },
  };
}

/** Re-paint only the arm body with a new palette (track change). */
export function setArmAccent(sprites, palette) {
  sprites.arm = makeArm(sprites.a, sprites.box, sprites.dpr, 1, 0, true, armAccent(palette));
}

/**
 * sprites from buildTonearm; lift 0..1 (may overshoot slightly: spring).
 * The shadow falls mostly downwards and spreads as the arm rises.
 */
export function drawTonearm(g, L, sprites, theta, lift) {
  const p = L.pivot;
  const R = L.R;
  const { x0, y0, w, h } = sprites.box;
  // static parts and their shadow
  const b = sprites.base;
  const bs = sprites.baseShadow;
  g.globalAlpha = 0.5;
  g.drawImage(bs.canvas, bs.x + 0.006 * R, bs.y + 0.016 * R, bs.w, bs.h);
  g.globalAlpha = 1;
  g.drawImage(b.canvas, b.x, b.y, b.w, b.h);
  // arm shadow
  const k = 1 + 0.03 * lift;
  const off = (0.016 + 0.05 * Math.max(0, lift)) * R;
  const lo = clamp(1 - lift, 0, 1);
  const hi = clamp(lift, 0, 1);
  g.save();
  g.translate(p.x + off * 0.35, p.y + off);
  g.rotate(theta);
  g.scale(k, k);
  if (lo > 0.01) {
    g.globalAlpha = 0.5 * lo;
    g.drawImage(sprites.shadowLo, x0, y0, w, h);
  }
  if (hi > 0.01) {
    g.globalAlpha = 0.32 * hi;
    g.drawImage(sprites.shadowHi, x0, y0, w, h);
  }
  g.restore();
  // arm
  g.save();
  g.translate(p.x, p.y);
  g.rotate(theta);
  g.scale(k, k);
  g.drawImage(sprites.arm, x0, y0, w, h);
  g.restore();
  // bearing cap
  const cs = sprites.cap.size;
  g.drawImage(sprites.cap.canvas, p.x - cs / 2, p.y - cs / 2, cs, cs);
}

function toWorld(L, theta, lx, ly, out) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  out.x = L.pivot.x + lx * c - ly * s;
  out.y = L.pivot.y + lx * s + ly * c;
  return out;
}

/** Headshell centre in CSS px (for hit testing). */
export function headshellCenter(L, theta, out) {
  const a = geo(L);
  return toWorld(L, theta, a.hx, a.hy, out);
}

/** Tube end (headshell back) in CSS px. */
export function tubeEnd(L, theta, out) {
  const a = geo(L);
  return toWorld(L, theta, a.bx, a.by, out);
}

/** Is (x, y) on the static pivot assembly (arm board, housing, cue lever)? */
export function onArmBase(L, x, y) {
  const bc = boardCentre(L);
  if (Math.hypot(x - bc.x, y - bc.y) < K.boardR * L.R * 1.1) return true;
  const lv = leverPts(L);
  return Math.hypot(x - lv.ex, y - lv.ey) < 0.04 * L.R;
}
