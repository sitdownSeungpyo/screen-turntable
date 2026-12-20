// Grab the record: circular motion scratches (1 rev = 60/rpm s), a fast
// straight swipe flings the record off (left = next, right = previous).

import { fmtTime } from '../lib/util.js';
import { classifyGesture, mayStillFling } from '../lib/gesture.js';

const MAX_SAMPLES = 240;

export class ScratchFling {
  constructor(app) {
    this.app = app;
    this.samples = [];
    this.allowSeek = false;
    this.moved = false;
  }

  tryStart(pt) {
    const { deck, renderer, player } = this.app;
    const L = renderer.L;
    if (!player.track || deck.swap || deck.arm.drag !== null) return null;
    const d = Math.hypot(pt.x - L.spindle.x, pt.y - L.spindle.y);
    if (d > L.recordR) return null;
    this.samples = [{ t: pt.t, x: pt.x, y: pt.y }];
    this.allowSeek = false;
    this.moved = false;
    deck.beginScratch(this._angle(pt), player.progressAt(), pt.t);
    return this;
  }

  _angle(pt) {
    const sp = this.app.renderer.L.spindle;
    return Math.atan2(pt.y - sp.y, pt.x - sp.x);
  }

  move(pt) {
    const { deck, player, hud } = this.app;
    if (!deck.scratch) return;
    if (this.samples.length < MAX_SAMPLES) this.samples.push({ t: pt.t, x: pt.x, y: pt.y });
    else this.samples[MAX_SAMPLES - 1] = { t: pt.t, x: pt.x, y: pt.y };
    const pos = deck.moveScratch(this._angle(pt), pt.t, player.durationMs);
    if (Math.abs(deck.scratch.total) > 0.02) this.moved = true;
    // Hold seeks back while the gesture could still be a fling.
    if (!this.allowSeek) this.allowSeek = !mayStillFling(this.samples);
    if (this.allowSeek) player.seek(pos);
    const c = this.app.toClient(pt.x, pt.y);
    hud.showTip(c.x, c.y - 24, `${fmtTime(pos)} / ${fmtTime(player.durationMs)}`);
  }

  end(pt, cancelled) {
    const { deck, renderer, player, hud } = this.app;
    hud.hideTip();
    const s = deck.endScratch();
    if (!s) return;
    this.samples.push({ t: pt.t, x: pt.x, y: pt.y });
    const L = renderer.L;
    const cls = cancelled ? { type: 'tap' } : classifyGesture(this.samples, L.spindle, L.recordR);
    if (cls.type === 'fling') {
      const g = cls.stats;
      const len = Math.hypot(g.dx, g.dy) || 1;
      this.app.fling(cls.direction, { x: g.dx / len, y: g.dy / len });
      return;
    }
    if (this.moved) {
      player.seek(s.posMs);
      player.flushSeek();
    }
  }
}
