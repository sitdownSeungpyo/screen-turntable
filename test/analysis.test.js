import test from 'node:test';
import assert from 'node:assert/strict';
import { Analyzer, bandEdges, estimateBpm } from '../server/analysis.js';

const SR = 48000;

/** Interleaved stereo Int16Array from a mono generator f(tSeconds) -> -1..1. */
function stereo(seconds, f) {
  const n = Math.round(seconds * SR);
  const out = new Int16Array(n * 2);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, f(i / SR)));
    out[2 * i] = out[2 * i + 1] = Math.round(v * 32767);
  }
  return out;
}

/** Feeds PCM in 2048-sample chunks (like pw-record) and returns all frames. */
function run(analyzer, pcm) {
  const frames = [];
  const chunk = 2048 * 2;
  for (let off = 0; off < pcm.length; off += chunk) {
    const part = pcm.subarray(off, off + chunk);
    frames.push(...analyzer.push(part, ((off + part.length) / 2 / SR) * 1000));
  }
  return frames;
}

// Deterministic noise so tests are repeatable.
function lcg(seed = 1) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
}

test('32 log-spaced bands from 30 Hz to 16 kHz', () => {
  const a = new Analyzer();
  const frames = run(a, stereo(0.2, (t) => 0.5 * Math.sin(2 * Math.PI * 440 * t)));
  assert.ok(frames.length > 0);
  for (const f of frames) assert.equal(f.bands.length, 32);
  const e = bandEdges();
  assert.equal(e.length, 33);
  assert.ok(Math.abs(e[0] - 30) < 1e-9 && Math.abs(e[32] - 16000) < 1e-6);
  const ratio = e[1] / e[0];
  for (let i = 1; i < 32; i++) assert.ok(Math.abs(e[i + 1] / e[i] - ratio) < 1e-9);
});

test('hop 800 @ 48 kHz gives 60 frames/s', () => {
  const frames = run(new Analyzer(), stereo(1, (t) => 0.3 * Math.sin(2 * Math.PI * 200 * t)));
  assert.equal(frames.length, 60);
  assert.ok(frames.every((f) => f.type === 'frame' && typeof f.t === 'number'));
});

test('1 kHz sine peaks in the band containing 1 kHz', () => {
  const a = new Analyzer();
  const frames = run(a, stereo(0.5, (t) => 0.5 * Math.sin(2 * Math.PI * 1000 * t)));
  const e = bandEdges();
  let expected = -1;
  for (let b = 0; b < 32; b++) if (e[b] <= 1000 && 1000 < e[b + 1]) expected = b;
  const raw = a.lastRaw.rawBands;
  let peak = 0;
  for (let b = 1; b < 32; b++) if (raw[b] > raw[peak]) peak = b;
  assert.equal(peak, expected, `raw peak band ${peak}, expected ${expected}`);
  const last = frames.at(-1);
  assert.ok(last.bands[expected] > 0.9, `normalized level ${last.bands[expected]}`);
  assert.ok(last.mid > last.bass && last.mid > last.treble);
  assert.equal(last.silent, false);
});

test('silence -> silent true and levels decay to ~0', () => {
  const a = new Analyzer();
  const loud = run(a, stereo(1, (t) => 0.6 * Math.sin(2 * Math.PI * 100 * t) + 0.2 * Math.sin(2 * Math.PI * 3000 * t)));
  const before = loud.at(-1);
  assert.equal(before.silent, false);
  assert.ok(before.rms > 0.5 && before.bass > 0.5);

  const quiet = run(a, stereo(1.5, () => 0));
  // Not silent immediately (hold ~300 ms), silent afterwards.
  assert.equal(quiet[2].silent, false);
  const firstSilent = quiet.findIndex((f) => f.silent);
  assert.ok(firstSilent >= 17 && firstSilent <= 22, `first silent frame ${firstSilent}`);
  assert.ok(quiet.slice(firstSilent).every((f) => f.silent && !f.beat && f.bpm === null));
  // Monotonic decay after going silent.
  for (let i = firstSilent + 1; i < quiet.length; i++) assert.ok(quiet[i].rms <= quiet[i - 1].rms);
  const end = quiet.at(-1);
  for (const k of ['rms', 'rmsL', 'rmsR', 'bass', 'mid', 'treble', 'flux']) assert.ok(end[k] < 0.01, `${k}=${end[k]}`);
  assert.ok(Math.max(...end.bands) < 0.01);
});

test('120 BPM kick train -> beats every ~500 ms and bpm ~ 120', () => {
  const a = new Analyzer();
  const noise = lcg(7);
  const period = 0.5;
  const pcm = stereo(10, (t) => {
    const tk = t % period;
    // Kick: pitch-swept sine with fast exponential decay, plus a little broadband noise.
    const f = 50 + 100 * Math.exp(-tk / 0.02);
    const kick = 0.8 * Math.exp(-tk / 0.12) * Math.sin(2 * Math.PI * f * tk);
    return kick + 0.02 * noise();
  });
  const frames = run(a, pcm);
  const beatTimes = frames.filter((f) => f.beat).map((f) => f.t);
  assert.ok(beatTimes.length >= 18 && beatTimes.length <= 21, `beats ${beatTimes.length}`);
  for (let i = 1; i < beatTimes.length; i++) {
    const d = beatTimes[i] - beatTimes[i - 1];
    assert.ok(Math.abs(d - 500) <= 20, `interval ${d} ms`);
  }
  const bpm = frames.at(-1).bpm;
  assert.ok(bpm !== null && Math.abs(bpm - 120) <= 5, `bpm ${bpm}`);
  assert.ok(frames.filter((f) => f.beat).every((f) => f.beatStrength > 0 && f.beatStrength <= 1));
});

test('pushBuffer handles chunks split mid-sample', () => {
  const pcm = stereo(0.5, (t) => 0.5 * Math.sin(2 * Math.PI * 440 * t));
  const buf = Buffer.from(pcm.buffer);
  const a = new Analyzer();
  const frames = [];
  for (let off = 0; off < buf.length; off += 1001) frames.push(...a.pushBuffer(buf.subarray(off, off + 1001), 0));
  assert.equal(frames.length, 30);
});

test('estimateBpm: median, octave folding, null with too few beats', () => {
  assert.equal(estimateBpm([0, 0.5, 1]), null);
  assert.equal(estimateBpm([0, 0.5, 1, 1.5, 2]), 120);
  assert.equal(estimateBpm([0, 0.25, 0.5, 0.75, 1]), 120); // 240 folded down
  assert.equal(estimateBpm([0, 1.5, 3, 4.5]), 80);
  assert.equal(estimateBpm([0, 0.5, 1.2, 1.5, 2, 2.5]), 120); // robust to one outlier
});
