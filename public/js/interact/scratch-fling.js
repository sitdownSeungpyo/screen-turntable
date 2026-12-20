// Grab the record: circular motion scratches (1 rev = 60/rpm s), a fast
// straight swipe flings the record off (left = next, right = previous).
// A hand held still on the playing record stops it and pauses playback;
// letting go spins it back up and resumes (at the scratched position if moved).

import { fmtTime } from '../lib/util.js';
import { classifyGesture, mayStillFling, isStill, HOLD } from '../lib/gesture.js';

const MAX_SAMPLES = 240;

export class ScratchFling {
  constructor(app) {
    this.app = app;
    this.samples = [];
    this.allowSeek = false;
    this.moved = false;
    this.held = false; // the hold paused playback during this gesture
    this.pauseP = null; // the hold's pause command (resolves true when it went through)
    this.holdTimer = null;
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
    this.held = false;
    deck.beginScratch(this._angle(pt), player.progressAt(), pt.t);
    this._cancelHold();
    // Only a playing record under the stylus can be stopped by hand.
    if (player.isPlaying && !deck.arm.drop && !deck.arm.restPinned) this.holdTimer = setTimeout(() => this._hold(), HOLD.ms);
    return this;
  }

  _angle(pt) {
    const sp = this.app.renderer.L.spindle;
    return Math.atan2(pt.y - sp.y, pt.x - sp.x);
  }

  _cancelHold() {
    clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  /** The pointer stayed still: the record stops under the hand, playback pauses (one command). */
  _hold() {
    this.holdTimer = null;
    const { deck, player, hud } = this.app;
    if (!deck.scratch || !player.isPlaying || !isStill(this.samples)) return;
    const pos = player.progressAt();
    const pauseP = player.pause();
    if (player.isPlaying) return; // rate-limited: the block message is shown, the gesture stays a plain scratch
    this.pauseP = pauseP;
    this.held = true;
    this.moved = false;
    deck.scratch.posMs = pos;
    deck.scratch.total = 0;
    deck.handHold = true;
    const last = this.samples[this.samples.length - 1];
    const c = this.app.toClient(last.x, last.y);
    hud.showTip(c.x, c.y - 24, `일시정지 · ${fmtTime(pos)} / ${fmtTime(player.durationMs)}`);
  }

  move(pt) {
    const { deck, player, hud } = this.app;
    if (!deck.scratch) return;
    if (this.samples.length < MAX_SAMPLES) this.samples.push({ t: pt.t, x: pt.x, y: pt.y });
    else this.samples[MAX_SAMPLES - 1] = { t: pt.t, x: pt.x, y: pt.y };
    if (this.holdTimer && !isStill(this.samples)) this._cancelHold();
    const pos = deck.moveScratch(this._angle(pt), pt.t, player.durationMs);
    if (Math.abs(deck.scratch.total) > 0.02) this.moved = true;
    if (this.held) {
      // Paused by the hand: show the new position, send it once with the resume.
      if (this.moved) player.scrub(pos);
    } else {
      // Hold seeks back while the gesture could still be a fling.
      if (!this.allowSeek) this.allowSeek = !mayStillFling(this.samples);
      if (this.allowSeek) player.seek(pos);
    }
    const c = this.app.toClient(pt.x, pt.y);
    const time = `${fmtTime(pos)} / ${fmtTime(player.durationMs)}`;
    hud.showTip(c.x, c.y - 24, this.held && !this.moved ? `일시정지 · ${time}` : time);
  }

  end(pt, cancelled) {
    const { deck, renderer, player, hud } = this.app;
    hud.hideTip();
    this._cancelHold();
    const s = deck.endScratch();
    if (!s) return;
    if (this.held) {
      this.held = false;
      this._resume(s.posMs, this.moved);
      return;
    }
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

  /**
   * Let go after a hold (also on cancel / lost capture): one play command, with the position when the
   * record was turned. Sent after the pause has settled so the two cannot arrive out of order.
   */
  _resume(posMs, moved) {
    const { deck, player } = this.app;
    const pauseP = this.pauseP;
    this.pauseP = null;
    deck.fastSpinUntil = performance.now() + 2000;
    pauseP.then((ok) => {
      deck.handHold = false;
      if (!ok) return; // the pause failed (reported): there is nothing to resume
      if (moved) player.seekAndPlay(posMs);
      else player.play();
    });
  }
}
