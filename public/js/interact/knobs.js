// The arm base: the pivot assembly (arm board, bearing, cue lever) and the
// back half of the tube act as the cue lever (click = lift-pause /
// lower-resume). RPM and volume live in the control strip (ui/strip.js).

import { onArmBase } from '../render/tonearm.js';

/** 'cue' when (x, y) is on the pivot assembly or the base end of the tube, else null. */
export function hitControl(L, x, y, theta) {
  if (theta === null || theta === undefined) return null;
  if (x < 0 || y < 0 || x > L.W || y > L.H) return null;
  if (onArmBase(L, x, y)) return 'cue';
  const p = L.pivot;
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);
  const along = (x - p.x) * dx + (y - p.y) * dy;
  const lat = Math.abs(-(x - p.x) * dy + (y - p.y) * dx);
  if (along > 0 && along < L.armLen * 0.55 && lat < 0.05 * L.R) return 'cue';
  return null;
}

class Click {
  constructor(app) {
    this.app = app;
  }
  move() {}
  end(pt, cancelled) {
    if (cancelled || hitControl(this.app.renderer.L, pt.x, pt.y, this.app.deck.arm.theta) !== 'cue') return;
    this.app.cue();
  }
}

export class Knobs {
  constructor(app) {
    this.app = app;
  }

  tryStart(pt) {
    const { renderer, deck } = this.app;
    if (deck.swap || !hitControl(renderer.L, pt.x, pt.y, deck.arm.theta)) return null;
    return new Click(this.app);
  }

  /** The canvas has no wheel control any more (volume is in the strip). */
  wheel() {
    return false;
  }
}
