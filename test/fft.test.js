import test from 'node:test';
import assert from 'node:assert/strict';
import { createFFT } from '../server/fft.js';

test('FFT matches a naive DFT', () => {
  const n = 64;
  const x = Array.from({ length: n }, (_, i) => Math.sin(i * 0.7) + 0.3 * Math.cos(i * 2.1) + (i % 5) * 0.1);
  const re = Float64Array.from(x);
  const im = new Float64Array(n);
  createFFT(n).transform(re, im);
  for (let k = 0; k < n; k++) {
    let r = 0;
    let s = 0;
    for (let i = 0; i < n; i++) {
      r += x[i] * Math.cos((2 * Math.PI * k * i) / n);
      s -= x[i] * Math.sin((2 * Math.PI * k * i) / n);
    }
    assert.ok(Math.abs(re[k] - r) < 1e-9 && Math.abs(im[k] - s) < 1e-9, `bin ${k}`);
  }
});

test('FFT rejects non power-of-two sizes', () => {
  assert.throws(() => createFFT(1000));
});
