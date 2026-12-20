// Drag the headshell: arm lifts, tooltip shows the time under the stylus.
// Release over the record -> lower (~300 ms) and seek/play; elsewhere -> rest + pause.

import { clamp, fmtTime } from '../lib/util.js';
import { radiusForArmAngle, dropZone, positionForRadius, stylusPos } from '../lib/geometry.js';
import { headshellCenter, tubeEnd } from '../render/tonearm.js';

const tmp = { x: 0, y: 0 };

/**
 * Generous hit test: headshell (with cartridge and finger lift) or the front
 * half of the tube. The pivot assembly and the back half are the cue zone.
 */
export function hitArm(L, theta, x, y) {
  headshellCenter(L, theta, tmp);
  if (Math.hypot(x - tmp.x, y - tmp.y) < 0.15 * L.R) return true;
  const p = L.pivot;
  tubeEnd(L, theta, tmp);
  const len = Math.hypot(tmp.x - p.x, tmp.y - p.y);
  const dx = (tmp.x - p.x) / len;
  const dy = (tmp.y - p.y) / len;
  const along = (x - p.x) * dx + (y - p.y) * dy;
  const lat = Math.abs(-(x - p.x) * dy + (y - p.y) * dx);
  return along >= len * 0.5 && along <= len && lat < 0.045 * L.R;
}

export class TonearmDrag {
  constructor(app) {
    this.app = app;
    this.offset = 0;
  }

  tryStart(pt) {
    const { deck, renderer } = this.app;
    const L = renderer.L;
    if (deck.swap || deck.arm.theta === null || !hitArm(L, deck.arm.theta, pt.x, pt.y)) return null;
    this.offset = deck.arm.theta - Math.atan2(pt.y - L.pivot.y, pt.x - L.pivot.x);
    deck.arm.drop = null;
    deck.arm.drag = deck.arm.theta;
    this._tip(pt);
    return this;
  }

  move(pt) {
    const { deck, renderer } = this.app;
    const L = renderer.L;
    deck.arm.drag = clamp(Math.atan2(pt.y - L.pivot.y, pt.x - L.pivot.x) + this.offset, L.thetaMin, L.thetaMax);
    this._tip(pt);
  }

  _tip() {
    const { deck, renderer, player, hud } = this.app;
    const L = renderer.L;
    const theta = deck.arm.drag;
    const r = radiusForArmAngle(theta, L);
    stylusPos(theta, L, tmp);
    const c = this.app.toClient(tmp.x, tmp.y);
    let text;
    if (dropZone(r, L) === 'record') {
      const dur = player.durationMs;
      text = dur ? `${fmtTime(positionForRadius(r, L, dur))} / ${fmtTime(dur)}` : '재생';
    } else {
      text = '받침대에 놓으면 일시정지';
    }
    hud.showTip(c.x, c.y - 0.05 * L.R, text);
  }

  end(pt, cancelled) {
    const { deck, renderer, player, hud } = this.app;
    const L = renderer.L;
    hud.hideTip();
    const theta = deck.arm.drag;
    if (theta === null) return;
    const r = radiusForArmAngle(theta, L);
    if (!cancelled && dropZone(r, L) === 'record') {
      const dur = player.durationMs;
      const pos = dur ? positionForRadius(r, L, dur) : 0;
      deck.dropArm(theta, performance.now(), () => {
        if (!player.track) player.play();
        else if (player.isPlaying) {
          player.seek(pos);
          player.flushSeek();
        } else player.seekAndPlay(pos);
      });
    } else {
      deck.returnArmToRest();
      if (player.isPlaying) player.pause();
    }
  }
}
