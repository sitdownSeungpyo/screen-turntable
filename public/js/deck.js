// Turntable runtime state: motor inertia, record angle, scratch, tonearm
// motion/lift and the record swap animation. DOM-free.

import { armAngleForProgress, radiusForArmAngle, rpmValue, scratchDeltaMs, RPM_33, RPM_45 } from './lib/geometry.js';
import { clamp, damp, easeInOutCubic, easeOutQuad, easeInCubic, wrapAngle, TAU } from './lib/util.js';

export const SPIN_UP_MS = 1200;
export const SPIN_DOWN_MS = 2500;
export const HAND_SPIN_UP_MS = 500; // let go after a hand hold: the running motor brings the record back fast
export const HAND_STOP_MS = 150; // grabbed: the record slips this long under the hand, then stands still
export const DROP_MS = 300;
export const RAISE_MS = 160;
export const SWAP_OUT_MS = 520;
export const SWAP_IN_MS = 720;
export const SWAP_TIMEOUT_MS = 8000;

/** Spring-like settle with a small overshoot (record landing on the spindle). */
const easeOutBack = (t) => {
  const c = 0.9;
  return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2;
};

export class Deck {
  constructor(rpmSel = 33) {
    this.rpmSel = Number(rpmSel) === 45 ? 45 : 33;
    this.rpmAnim = this.rpmSel === 45 ? 1 : 0;
    this.angle = 0;
    this.motor = 0;
    this._ramp = { from: 0, to: 0, t0: 0, dur: 1 };
    this.omega = 0; // visual angular velocity (rad/s) of the record
    this.scratch = null;
    this.arm = {
      theta: null,
      lift: 0,
      drag: null, // theta while the user holds the arm
      drop: null, // {theta, t0, onTouch}
      restPinned: false,
      moving: false,
    };
    this.swap = null;
    this.flash = 0;
    this.flashR = 0;
    this.lastTouchAt = 0;
    this.handHold = false; // playback paused by a hand on the record: the stylus stays in the groove
    this.fastSpinUntil = 0; // the next spin-up before this time uses HAND_SPIN_UP_MS
  }

  get rpm() {
    return this.rpmSel === 45 ? RPM_45 : RPM_33;
  }

  setRpm(sel) {
    this.rpmSel = Number(sel) === 45 ? 45 : 33;
  }

  /** Current record speed in rad/s at full motor. */
  _omegaFull() {
    const rpm = RPM_33 + (RPM_45 - RPM_33) * this.rpmAnim;
    return (rpm / 60) * TAU;
  }

  _rampMotor(to, now) {
    if (this._ramp.to === to) return;
    const from = this.motor;
    const span = Math.abs(to - from);
    let ms = SPIN_DOWN_MS;
    if (to > from) {
      ms = now < this.fastSpinUntil ? HAND_SPIN_UP_MS : SPIN_UP_MS;
      this.fastSpinUntil = 0;
    }
    this._ramp = { from, to, t0: now, dur: Math.max(1, ms * span) };
  }

  _updateMotor(now) {
    const r = this._ramp;
    const t = clamp((now - r.t0) / r.dur, 0, 1);
    const e = r.to > r.from ? easeInOutCubic(t) : easeOutQuad(t);
    this.motor = r.from + (r.to - r.from) * e;
  }

  // ---- scratch ------------------------------------------------------------

  beginScratch(pointerAngle, posMs, now) {
    this.scratch = { last: pointerAngle, posMs, vel: 0, lastT: now, total: 0, slip: this.omega };
    this.motor = 0;
    this._ramp = { from: 0, to: 0, t0: now, dur: 1 };
  }

  moveScratch(pointerAngle, now, durationMs) {
    const s = this.scratch;
    if (!s) return 0;
    const d = wrapAngle(pointerAngle - s.last);
    s.last = pointerAngle;
    this.angle += d;
    s.total += d;
    s.posMs = clamp(s.posMs + scratchDeltaMs(d, rpmValue(this.rpmSel)), 0, Math.max(0, durationMs - 500));
    const dt = Math.max(1, now - s.lastT) / 1000;
    s.vel = s.vel * 0.6 + (d / dt) * 0.4;
    s.lastT = now;
    return s.posMs;
  }

  endScratch() {
    const s = this.scratch;
    this.scratch = null;
    return s;
  }

  // ---- tonearm ------------------------------------------------------------

  /** Lower the arm at `theta`; onTouch fires when the stylus reaches the record. */
  dropArm(theta, now, onTouch) {
    this.arm.drag = null;
    this.arm.restPinned = false;
    this.arm.theta = theta;
    this.arm.drop = { theta, t0: now, onTouch };
  }

  returnArmToRest() {
    this.arm.drag = null;
    this.arm.drop = null;
    this.arm.restPinned = true;
  }

  // ---- swap ---------------------------------------------------------------

  /** Start the record swap: out along outDir, new record comes from inFrom. */
  startSwap(kind, outDir, inFrom, fromKey, now) {
    if (this.swap && this.swap.phase !== 'in') {
      this.swap.apiDone = false;
      this.swap.kind = kind;
      return;
    }
    this.scratch = null;
    this.arm.drag = null;
    this.arm.drop = null;
    this.swap = { kind, phase: 'out', t0: now, phaseT0: now, outDir, inFrom, fromKey, apiDone: false, apiDoneAt: 0 };
  }

  swapApiDone(now) {
    if (this.swap) {
      this.swap.apiDone = true;
      this.swap.apiDoneAt = now;
    }
  }

  swapEnter(now) {
    if (this.swap && this.swap.phase === 'wait') {
      this.swap.phase = 'in';
      this.swap.phaseT0 = now;
    }
  }

  /** Translation of the record for the swap animation (CSS px) and visibility. */
  swapOffset(L, now, out) {
    out.x = 0;
    out.y = 0;
    out.spin = 0;
    out.visible = true;
    const s = this.swap;
    if (!s) return out;
    const dist = Math.max(L.W, L.H) * 1.15;
    if (s.phase === 'out') {
      const k = easeInCubic(clamp((now - s.phaseT0) / SWAP_OUT_MS, 0, 1));
      out.x = s.outDir.x * dist * k;
      out.y = s.outDir.y * dist * k;
      out.spin = k * 2.4;
    } else if (s.phase === 'wait') {
      out.visible = false;
    } else {
      const k = 1 - easeOutBack(clamp((now - s.phaseT0) / SWAP_IN_MS, 0, 1));
      out.x = s.inFrom.x * dist * k;
      out.y = s.inFrom.y * dist * k;
      out.spin = -k * 1.6;
    }
    return out;
  }

  // ---- frame update ---------------------------------------------------------

  /**
   * s = {L, hasTrack, isPlaying, progress (0..1)}; dt in seconds.
   */
  update(now, dt, s) {
    const L = s.L;
    // swap phases
    const sw = this.swap;
    if (sw) {
      if (sw.phase === 'out' && now - sw.phaseT0 >= SWAP_OUT_MS) {
        sw.phase = 'wait';
        sw.phaseT0 = now;
      } else if (sw.phase === 'wait' && now - sw.t0 > SWAP_TIMEOUT_MS) {
        this.swapEnter(now);
      } else if (sw.phase === 'in' && now - sw.phaseT0 >= SWAP_IN_MS) {
        this.swap = null;
      }
    }

    // motor / rotation
    this.rpmAnim = damp(this.rpmAnim, this.rpmSel === 45 ? 1 : 0, 3, dt);
    this._rampMotor(s.isPlaying && !this.scratch ? 1 : 0, now);
    this._updateMotor(now);
    const w = this._omegaFull() * this.motor;
    if (this.scratch) {
      const sc = this.scratch;
      if (sc.slip) {
        this.angle += sc.slip * dt;
        sc.slip = Math.abs(sc.slip) < 0.05 ? 0 : sc.slip * Math.exp((-3000 * dt) / HAND_STOP_MS);
      }
      this.omega = sc.vel + sc.slip;
      if (now - sc.lastT > 60) sc.vel *= 0.8;
    } else {
      this.angle = (this.angle + w * dt) % TAU;
      this.omega = w;
    }

    // tonearm
    const arm = this.arm;
    if (arm.theta === null) arm.theta = L.thetaRest;
    const prevLift = arm.lift;
    let target;
    let liftTarget;
    if (arm.drag !== null) {
      target = clamp(arm.drag, L.thetaMin, L.thetaMax);
      arm.theta = damp(arm.theta, target, 28, dt);
      liftTarget = 1;
    } else if (arm.drop) {
      arm.theta = arm.drop.theta;
      target = arm.theta;
      liftTarget = 0;
      if (now - arm.drop.t0 >= DROP_MS) {
        const cb = arm.drop.onTouch;
        arm.drop = null;
        arm.lift = 0;
        this._touch(L, now);
        if (cb) cb();
      }
    } else {
      const toRest = !!this.swap || !s.hasTrack || arm.restPinned;
      target = toRest ? L.thetaRest : armAngleForProgress(s.progress, L);
      const delta = target - arm.theta;
      const far = Math.abs(delta) > 0.035;
      if (toRest) liftTarget = Math.abs(delta) > 0.01 ? 1 : 0;
      else if (far) liftTarget = 1;
      else liftTarget = s.isPlaying || this.handHold ? 0 : 1;
      // lift first, then swing; small changes glide in the groove
      if (far) {
        if (arm.lift >= 0.85) arm.theta = damp(arm.theta, target, 5, dt);
      } else {
        arm.theta = damp(arm.theta, target, 14, dt);
      }
      arm.moving = far;
    }
    if (!arm.drop) {
      const rate = liftTarget > arm.lift ? dt * (1000 / RAISE_MS) : dt * (1000 / DROP_MS);
      arm.lift = liftTarget > arm.lift ? Math.min(liftTarget, arm.lift + rate) : Math.max(liftTarget, arm.lift - rate);
      if (prevLift > 0.05 && arm.lift === 0 && target !== L.thetaRest && s.hasTrack && !this.swap) this._touch(L, now);
    } else {
      arm.lift = 1 - clamp((now - arm.drop.t0) / DROP_MS, 0, 1);
    }

    this.flash = Math.max(0, this.flash - dt * 2.6);
  }

  _touch(L, now) {
    const r = radiusForArmAngle(this.arm.theta, L);
    if (r > L.recordR * 1.02) return;
    this.flash = 1;
    this.flashR = r;
    this.lastTouchAt = now;
  }

  /** Is anything animating (used to decide the idle frame rate)? */
  isAnimating() {
    return this.motor > 0.001 || !!this.swap || !!this.scratch || this.arm.drag !== null || !!this.arm.drop || this.arm.moving || this.flash > 0 || (this.arm.lift > 0 && this.arm.lift < 1);
  }
}
