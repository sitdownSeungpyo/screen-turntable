// Pure audio analysis: interleaved s16 stereo PCM -> visualizer frames (see docs/PROTOCOL.md).
// No I/O here so it can be unit-tested with synthetic signals.

import { createFFT, hannWindow } from './fft.js';

export const DEFAULTS = Object.freeze({
  sampleRate: 48000,
  fftSize: 2048,
  hop: 800, // 48000 / 800 = 60 frames/s
  bandCount: 32,
  fMin: 30,
  fMax: 16000,
  attack: 0.6, // smoothing per frame when rising
  release: 0.15, // smoothing per frame when falling
  spectralGamma: 0.5, // perceptual curve for bands/bass/mid/treble after normalization
  normHalfLifeS: 6, // running-max half-life of the adaptive normalizers
  bandFloor: 2e-4, // per-bin amplitude floor (full-scale sine ~= 1)
  rmsFloor: 0.01, // raw RMS floor (-40 dBFS)
  silenceRms: 1e-3, // raw RMS below this ...
  silenceHoldS: 0.3, // ... for longer than this => silent
  beatLowHz: 20,
  beatHighHz: 150,
  beatHistoryS: 1, // adaptive threshold window
  beatK: 2, // threshold = mean + k * std
  beatMinFlux: 0.3, // absolute minimum flux for a beat (log-magnitude units)
  beatRefractoryS: 0.25,
  bpmWindowS: 8,
  bpmMin: 60,
  bpmMax: 200,
});

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const round3 = (x) => Math.round(x * 1000) / 1000;

/** Slow-decaying running max with a floor; maps a raw level to 0..1. */
class Normalizer {
  constructor(floor, decay) {
    this.floor = floor;
    this.decay = decay;
    this.ref = 0;
  }
  apply(x, update) {
    if (update) this.ref = Math.max(x, this.ref * this.decay);
    return clamp01(x / Math.max(this.ref, this.floor));
  }
}

export function bandEdges(count = DEFAULTS.bandCount, fMin = DEFAULTS.fMin, fMax = DEFAULTS.fMax) {
  const edges = new Float64Array(count + 1);
  for (let i = 0; i <= count; i++) edges[i] = fMin * Math.pow(fMax / fMin, i / count);
  return edges;
}

export class Analyzer {
  constructor(options = {}) {
    const o = { ...DEFAULTS, ...options };
    this.o = o;
    this.fft = createFFT(o.fftSize);
    this.window = hannWindow(o.fftSize);
    let wsum = 0;
    for (const w of this.window) wsum += w;
    this.ampScale = 2 / wsum; // full-scale sine -> peak bin amplitude ~1
    this.binHz = o.sampleRate / o.fftSize;
    this.nBins = o.fftSize / 2 + 1;
    this.fps = o.sampleRate / o.hop;
    this.edges = bandEdges(o.bandCount, o.fMin, o.fMax);

    // Each band is either a contiguous bin range [lo, hi) or, when narrower than one bin,
    // a fractional bin position interpolated at the band's geometric center.
    this.bandDefs = [];
    for (let b = 0; b < o.bandCount; b++) {
      const lo = Math.ceil(this.edges[b] / this.binHz);
      const hi = Math.ceil(this.edges[b + 1] / this.binHz);
      if (hi > lo) this.bandDefs.push({ lo, hi });
      else this.bandDefs.push({ pos: Math.sqrt(this.edges[b] * this.edges[b + 1]) / this.binHz });
    }
    const range = (f0, f1) => ({
      lo: Math.max(1, Math.ceil(f0 / this.binHz)),
      hi: Math.min(this.nBins, Math.ceil(f1 / this.binHz)),
    });
    this.bassRange = range(20, 150);
    this.midRange = range(150, 2000);
    this.trebleRange = range(2000, 16000);
    this.beatRange = range(o.beatLowHz, o.beatHighHz);

    this.re = new Float64Array(o.fftSize);
    this.im = new Float64Array(o.fftSize);
    this.mag = new Float64Array(this.nBins);
    this.reset();
  }

  reset() {
    const o = this.o;
    const decay = Math.pow(0.5, 1 / (o.normHalfLifeS * this.fps));
    this.ring = new Float64Array(o.fftSize);
    this.ringPos = 0;
    this.sinceHop = 0;
    this.sumL = 0;
    this.sumR = 0;
    this.leftover = null;
    this.sampleClock = 0; // total stereo frames consumed (deterministic time base)

    this.bandNorm = Array.from({ length: o.bandCount }, () => new Normalizer(o.bandFloor, decay));
    this.bassNorm = new Normalizer(o.bandFloor, decay);
    this.midNorm = new Normalizer(o.bandFloor, decay);
    this.trebleNorm = new Normalizer(o.bandFloor, decay);
    this.rmsNorm = new Normalizer(o.rmsFloor, decay);
    this.rmsLNorm = new Normalizer(o.rmsFloor, decay);
    this.rmsRNorm = new Normalizer(o.rmsFloor, decay);
    this.fluxNorm = new Normalizer(o.beatMinFlux * 2, decay);

    this.bands = new Float64Array(o.bandCount);
    this.levels = { rms: 0, rmsL: 0, rmsR: 0, bass: 0, mid: 0, treble: 0 };

    this.prevLog = new Float64Array(this.beatRange.hi - this.beatRange.lo);
    this.fluxHist = [];
    this.lastBeatS = -Infinity;
    this.beatTimes = [];
    this.quietS = 0;
    this.lastRaw = null;
  }

  /** Accepts a raw s16le stereo Buffer chunk (may split samples); returns frames. */
  pushBuffer(buf, tEnd = Date.now()) {
    if (this.leftover) {
      buf = Buffer.concat([this.leftover, buf]);
      this.leftover = null;
    }
    const usable = buf.length - (buf.length % 4);
    if (usable < buf.length) this.leftover = Buffer.from(buf.subarray(usable));
    if (usable === 0) return [];
    const aligned = buf.byteOffset % 2 === 0 ? buf : Buffer.from(buf);
    const samples = new Int16Array(aligned.buffer, aligned.byteOffset, usable / 2);
    return this.push(samples, tEnd);
  }

  /** Interleaved stereo Int16Array; tEnd = wall-clock ms at the end of this chunk. */
  push(samples, tEnd = Date.now()) {
    const o = this.o;
    const frames = [];
    const n = samples.length >> 1;
    for (let i = 0; i < n; i++) {
      const l = samples[2 * i] / 32768;
      const r = samples[2 * i + 1] / 32768;
      this.ring[this.ringPos] = (l + r) * 0.5;
      this.ringPos = (this.ringPos + 1) % o.fftSize;
      this.sumL += l * l;
      this.sumR += r * r;
      this.sampleClock++;
      if (++this.sinceHop >= o.hop) {
        const remaining = n - 1 - i;
        frames.push(this._analyze(Math.round(tEnd - (remaining * 1000) / o.sampleRate)));
      }
    }
    return frames;
  }

  _analyze(t) {
    const o = this.o;
    const N = o.fftSize;
    const re = this.re;
    const im = this.im;
    const mag = this.mag;

    // Raw per-channel RMS over the last hop.
    const rawL = Math.sqrt(this.sumL / this.sinceHop);
    const rawR = Math.sqrt(this.sumR / this.sinceHop);
    const rawRms = Math.sqrt((rawL * rawL + rawR * rawR) / 2);
    const hopS = this.sinceHop / o.sampleRate;
    this.sumL = 0;
    this.sumR = 0;
    this.sinceHop = 0;

    if (rawRms < o.silenceRms) this.quietS += hopS;
    else this.quietS = 0;
    const silent = this.quietS > o.silenceHoldS;
    const live = !silent;

    // Windowed FFT of the mono ring (oldest sample first).
    for (let i = 0; i < N; i++) {
      re[i] = this.ring[(this.ringPos + i) % N] * this.window[i];
      im[i] = 0;
    }
    this.fft.transform(re, im);
    for (let k = 0; k < this.nBins; k++) mag[k] = Math.hypot(re[k], im[k]) * this.ampScale;

    const rmsOf = ({ lo, hi }) => {
      let s = 0;
      for (let k = lo; k < hi; k++) s += mag[k] * mag[k];
      return hi > lo ? Math.sqrt(s / (hi - lo)) : 0;
    };

    const rawBands = new Float64Array(o.bandCount);
    for (let b = 0; b < o.bandCount; b++) {
      const d = this.bandDefs[b];
      if (d.pos !== undefined) {
        const i0 = Math.floor(d.pos);
        const f = d.pos - i0;
        rawBands[b] = mag[i0] * (1 - f) + mag[Math.min(i0 + 1, this.nBins - 1)] * f;
      } else {
        rawBands[b] = rmsOf(d);
      }
    }
    const rawBass = rmsOf(this.bassRange);
    const rawMid = rmsOf(this.midRange);
    const rawTreble = rmsOf(this.trebleRange);

    // Spectral flux on the low bins (log magnitude, half-wave rectified).
    let flux = 0;
    const { lo: blo, hi: bhi } = this.beatRange;
    for (let k = blo; k < bhi; k++) {
      const lg = Math.log1p(mag[k] / 1e-3);
      const d = lg - this.prevLog[k - blo];
      if (d > 0) flux += d;
      this.prevLog[k - blo] = lg;
    }
    flux /= bhi - blo;

    this.lastRaw = { rawBands, rawBass, rawMid, rawTreble, rawRms, rawL, rawR, flux };

    // Normalize (normalizers frozen while silent), then smooth.
    const smooth = (cur, target) => cur + (target - cur) * (target > cur ? o.attack : o.release);
    const spec = (norm, raw) => (live ? Math.pow(norm.apply(raw, true), o.spectralGamma) : 0);
    for (let b = 0; b < o.bandCount; b++) {
      this.bands[b] = smooth(this.bands[b], spec(this.bandNorm[b], rawBands[b]));
    }
    const lv = this.levels;
    lv.bass = smooth(lv.bass, spec(this.bassNorm, rawBass));
    lv.mid = smooth(lv.mid, spec(this.midNorm, rawMid));
    lv.treble = smooth(lv.treble, spec(this.trebleNorm, rawTreble));
    lv.rms = smooth(lv.rms, live ? this.rmsNorm.apply(rawRms, true) : 0);
    lv.rmsL = smooth(lv.rmsL, live ? this.rmsLNorm.apply(rawL, true) : 0);
    lv.rmsR = smooth(lv.rmsR, live ? this.rmsRNorm.apply(rawR, true) : 0);

    // Beat: flux above mean + k*std of the last ~1 s, with refractory period.
    const nowS = this.sampleClock / o.sampleRate;
    const hist = this.fluxHist;
    let beat = false;
    let beatStrength = 0;
    const fluxLevel = live ? this.fluxNorm.apply(flux, true) : 0;
    if (live) {
      let mean = 0;
      for (const v of hist) mean += v;
      mean /= hist.length || 1;
      let varSum = 0;
      for (const v of hist) varSum += (v - mean) * (v - mean);
      const std = Math.sqrt(varSum / (hist.length || 1));
      const threshold = Math.max(mean + o.beatK * std, o.beatMinFlux);
      if (
        hist.length >= Math.round(this.fps * 0.15) &&
        flux > threshold &&
        nowS - this.lastBeatS >= o.beatRefractoryS
      ) {
        beat = true;
        beatStrength = fluxLevel;
        this.lastBeatS = nowS;
        this.beatTimes.push(nowS);
      }
      hist.push(flux);
      if (hist.length > Math.round(this.fps * o.beatHistoryS)) hist.shift();
    } else {
      this.beatTimes.length = 0;
    }
    while (this.beatTimes.length && nowS - this.beatTimes[0] > o.bpmWindowS) this.beatTimes.shift();

    return {
      type: 'frame',
      t,
      silent,
      rms: round3(lv.rms),
      rmsL: round3(lv.rmsL),
      rmsR: round3(lv.rmsR),
      bass: round3(lv.bass),
      mid: round3(lv.mid),
      treble: round3(lv.treble),
      bands: Array.from(this.bands, round3),
      beat,
      beatStrength: round3(beatStrength),
      flux: round3(fluxLevel),
      bpm: live ? estimateBpm(this.beatTimes, o.bpmMin, o.bpmMax) : null,
    };
  }
}

/** 60 / median inter-beat interval, octave-folded into [min, max]; null with < 4 beats. */
export function estimateBpm(beatTimes, min = DEFAULTS.bpmMin, max = DEFAULTS.bpmMax) {
  if (beatTimes.length < 4) return null;
  const iv = [];
  for (let i = 1; i < beatTimes.length; i++) iv.push(beatTimes[i] - beatTimes[i - 1]);
  iv.sort((a, b) => a - b);
  const mid = iv.length >> 1;
  const median = iv.length % 2 ? iv[mid] : (iv[mid - 1] + iv[mid]) / 2;
  if (!(median > 0)) return null;
  let bpm = 60 / median;
  while (bpm < min) bpm *= 2;
  while (bpm > max) bpm /= 2;
  if (bpm < min || bpm > max) return null;
  return Math.round(bpm);
}
