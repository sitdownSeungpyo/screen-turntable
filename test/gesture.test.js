import test from 'node:test';
import assert from 'node:assert/strict';
import { HOLD, isStill, classifyGesture } from '../public/js/lib/gesture.js';
import { Deck, HAND_SPIN_UP_MS, SPIN_UP_MS } from '../public/js/deck.js';

const center = { x: 0, y: 0 };
const R = 400;
const line = (n, dt, fx) => Array.from({ length: n }, (_, i) => ({ t: i * dt, ...fx(i) }));

test('hold: a still or barely moving pointer is still', () => {
  assert.equal(isStill([]), true);
  assert.equal(isStill([{ t: 0, x: 100, y: 100 }]), true);
  // jitter inside the tolerance
  assert.equal(isStill(line(12, 20, (i) => ({ x: 100 + (i % 2 ? 3 : -2), y: 100 + (i % 3) }))), true);
  // a slow drift that stays inside the tolerance
  assert.equal(isStill(line(12, 20, (i) => ({ x: 100 + i * 0.4, y: 100 }))), true);
});

test('hold: leaving the tolerance once makes it a scratch / fling', () => {
  const s = line(5, 20, () => ({ x: 100, y: 100 }));
  s.push({ t: 120, x: 100 + HOLD.tolPx + 0.5, y: 100 });
  s.push({ t: 140, x: 100, y: 100 }); // coming back does not make it still again
  assert.equal(isStill(s), false);
  assert.equal(isStill([{ t: 0, x: 0, y: 0 }, { t: 10, x: 4.5, y: 4.5 }]), false); // 6.4 px diagonal
  assert.equal(isStill([{ t: 0, x: 0, y: 0 }, { t: 10, x: 4.5, y: 4.5 }], { ...HOLD, tolPx: 8 }), true);
});

test('hold thresholds stay in the agreed range', () => {
  assert.ok(HOLD.ms >= 200 && HOLD.ms <= 250);
  assert.ok(HOLD.tolPx > 0 && HOLD.tolPx <= 8);
  assert.ok(HAND_SPIN_UP_MS >= 400 && HAND_SPIN_UP_MS <= 600 && HAND_SPIN_UP_MS < SPIN_UP_MS);
});

test('a still press is a tap, a fast swipe a fling, a circle a scratch', () => {
  assert.equal(classifyGesture(line(15, 20, () => ({ x: -100, y: 200 })), center, R).type, 'tap');
  const fling = classifyGesture(line(9, 12, (i) => ({ x: -100 - i * 52, y: 200 })), center, R);
  assert.equal(fling.type, 'fling');
  assert.equal(fling.direction, 'next');
  const circle = line(25, 40, (i) => {
    const a = Math.PI * 0.9 + (i / 24) * Math.PI * 0.8;
    return { x: Math.cos(a) * 280, y: Math.sin(a) * 280 };
  });
  assert.equal(classifyGesture(circle, center, R).type, 'scratch');
});

const L = { thetaRest: 0, thetaMin: -1, thetaMax: 1 };
const run = (deck, t0, t1, isPlaying) => {
  for (let t = t0; t <= t1; t += 16) deck.update(t, 0.016, { L, hasTrack: false, isPlaying, progress: 0 });
};

test('deck: a grabbed record slips briefly, then stands still', () => {
  const d = new Deck(33);
  run(d, 0, 3000, true);
  assert.ok(d.omega > 3);
  d.beginScratch(0, 1000, 3000);
  run(d, 3016, 3016, true);
  assert.ok(d.omega > 0.5, 'still sliding right after the grab');
  run(d, 3032, 3250, true);
  assert.equal(d.omega, 0);
});

test('deck: letting go after a hold spins up in HAND_SPIN_UP_MS, otherwise SPIN_UP_MS', () => {
  const spinUpAfterGrab = (fast) => {
    const d = new Deck(33);
    run(d, 0, 3000, true);
    d.beginScratch(0, 1000, 3000);
    run(d, 3016, 3400, false);
    d.endScratch();
    if (fast) d.fastSpinUntil = 3400 + 2000;
    let t = 3416;
    while (d.motor < 1 && t < 6000) {
      d.update(t, 0.016, { L, hasTrack: false, isPlaying: true, progress: 0 });
      t += 16;
    }
    return t - 3416;
  };
  const fast = spinUpAfterGrab(true);
  const slow = spinUpAfterGrab(false);
  assert.ok(Math.abs(fast - HAND_SPIN_UP_MS) <= 40, `fast ${fast}`);
  assert.ok(Math.abs(slow - SPIN_UP_MS) <= 40, `slow ${slow}`);
});
