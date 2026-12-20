// Pointer router for the canvas: arm > arm base (cue) > record. One active gesture
// at a time (pointer capture); hover sets the cursor and arm highlight.

import { TonearmDrag, hitArm } from './tonearm-drag.js';
import { ScratchFling } from './scratch-fling.js';
import { Knobs, hitControl } from './knobs.js';

export function installPointer(canvas, app) {
  const arm = new TonearmDrag(app);
  const knobs = new Knobs(app);
  const scratch = new ScratchFling(app);
  const order = [arm, knobs, scratch];
  let active = null;
  let activeId = null;
  let rect = canvas.getBoundingClientRect();

  // Scene coordinates include the renderer's slow camera drift.
  const cam = app.renderer.cam;
  app.toClient = (x, y) => ({ x: x + rect.left + cam.x, y: y + rect.top + cam.y });

  const pt = (e) => ({ x: e.clientX - rect.left - cam.x, y: e.clientY - rect.top - cam.y, t: performance.now() });

  canvas.addEventListener('pointerdown', (e) => {
    if (active || (e.pointerType === 'mouse' && e.button !== 0)) return;
    rect = canvas.getBoundingClientRect();
    const p = pt(e);
    for (const h of order) {
      const g = h.tryStart(p);
      if (g) {
        active = g;
        activeId = e.pointerId;
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // capture unsupported: moves still arrive while over the canvas
        }
        canvas.style.cursor = 'grabbing';
        e.preventDefault();
        break;
      }
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (active) {
      if (e.pointerId !== activeId) return;
      const list = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
      if (list && list.length > 1) for (const ce of list) active.move(pt(ce));
      else active.move(pt(e));
      return;
    }
    if (e.pointerType !== 'mouse') return;
    const L = app.renderer.L;
    const p = pt(e);
    const overArm = app.deck.arm.theta !== null && hitArm(L, app.deck.arm.theta, p.x, p.y);
    app.renderer.hoverArm = overArm ? 1 : 0;
    let cursor = '';
    if (overArm) cursor = 'grab';
    else if (hitControl(L, p.x, p.y, app.deck.arm.theta)) cursor = 'pointer';
    else if (app.player.track && Math.hypot(p.x - L.spindle.x, p.y - L.spindle.y) < L.recordR) cursor = 'grab';
    canvas.style.cursor = cursor;
  });

  const finish = (e, cancelled) => {
    if (!active || e.pointerId !== activeId) return;
    const g = active;
    active = null;
    activeId = null;
    canvas.style.cursor = '';
    g.end(pt(e), cancelled);
  };
  canvas.addEventListener('pointerup', (e) => finish(e, false));
  canvas.addEventListener('pointercancel', (e) => finish(e, true));
  canvas.addEventListener('lostpointercapture', (e) => finish(e, false));

  canvas.addEventListener(
    'wheel',
    (e) => {
      rect = canvas.getBoundingClientRect();
      if (knobs.wheel(pt(e), e.deltaY)) e.preventDefault();
    },
    { passive: false },
  );
  window.addEventListener('resize', () => {
    rect = canvas.getBoundingClientRect();
  });
}
