// Living colour field behind the record: five soft blobs in the album colours
// drifting and morphing (a mesh-gradient look). WebGL fragment shader on a
// tiny canvas (~1/7 of the screen) that CSS scales up; a 2D fallback draws a
// few radial gradients on the same small canvas. No per-frame allocations.

import { rgbToHsl, hslToRgb } from '../lib/util.js';

const SCALE = 7; // screen px per field px

const VS = `attribute vec2 p;
varying vec2 uv;
void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

const FS = `precision mediump float;
varying vec2 uv;
uniform float t;
uniform float aspect;
uniform float swell;
uniform float bright;
uniform vec3 c0;
uniform vec3 c1;
uniform vec3 c2;
uniform vec3 c3;
uniform vec3 c4;
vec2 ctr(float i, float tt) {
  return vec2(aspect * (0.5 + 0.42 * sin(tt * (0.11 + 0.03 * i) + i * 1.9)),
              0.5 + 0.40 * cos(tt * (0.087 + 0.025 * i) + i * 2.7));
}
float blob(vec2 q, float i, float tt) {
  float r = (0.40 + 0.08 * sin(tt * 0.21 + i * 1.3)) * (1.0 + swell);
  vec2 d = q - ctr(i, tt);
  return exp(-dot(d, d) / (r * r));
}
void main() {
  vec2 q = vec2(uv.x * aspect, uv.y);
  q += 0.07 * vec2(sin(q.y * 3.1 + t * 0.23), cos(q.x * 2.3 - t * 0.19));
  float w0 = blob(q, 0.0, t) + 0.02;
  float w1 = blob(q, 1.0, t);
  float w2 = blob(q, 2.0, t);
  float w3 = blob(q, 3.0, t);
  float w4 = blob(q, 4.0, t);
  vec3 col = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3 + c4 * w4) / (w0 + w1 + w2 + w3 + w4);
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  col = max(mix(vec3(l), col, 1.15), 0.0);
  // a little darker on the left, where the type sits
  col *= bright * mix(0.8, 1.0, smoothstep(0.0, 0.7, uv.x));
  gl_FragColor = vec4(col, 1.0);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
  return s;
}

export class Gradient {
  constructor(canvas) {
    this.canvas = canvas;
    this.t = 0;
    this.cols = Array.from({ length: 5 }, () => new Float32Array(3));
    this.gl = null;
    this.g2 = null;
    this.w = 1;
    this.h = 1;
    try {
      const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
      if (gl) this._initGl(gl);
    } catch {
      this.gl = null; // shader/context failure: use the 2D fallback below
    }
    if (!this.gl) this.g2 = canvas.getContext('2d', { alpha: false });
  }

  _initGl(gl) {
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link');
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = (n) => gl.getUniformLocation(prog, n);
    this.u = { t: u('t'), aspect: u('aspect'), swell: u('swell'), bright: u('bright'), c: [u('c0'), u('c1'), u('c2'), u('c3'), u('c4')] };
    this.gl = gl;
  }

  resize(W, H) {
    this.w = Math.max(8, Math.ceil(W / SCALE));
    this.h = Math.max(8, Math.ceil(H / SCALE));
    this.canvas.width = this.w;
    this.canvas.height = this.h;
    if (this.gl) this.gl.viewport(0, 0, this.w, this.h);
  }

  /**
   * palette: {dominant, accent1, accent2} rgb 0..255 (already cross-faded).
   * Album palettes are often one hue, so the blobs are spread around it:
   * neighbours a little warmer / cooler, one deep shade. Only recomputed
   * when the palette changes (theme fades for ~1.5 s, then holds).
   */
  setColors(p) {
    const d = p.dominant;
    const a1 = p.accent1;
    const a2 = p.accent2;
    const sig = d[0] + d[1] * 3 + d[2] * 7 + a1[0] * 11 + a1[1] * 13 + a2[2] * 17;
    if (sig === this._sig) return;
    this._sig = sig;
    const set = (o, c, dh, sMul, lSet) => {
      const [h, s, l] = rgbToHsl(c[0], c[1], c[2]);
      const rgb = hslToRgb(h + dh, Math.min(0.85, s * sMul), lSet === undefined ? Math.min(0.62, Math.max(0.3, l)) : lSet);
      o[0] = rgb[0] / 255;
      o[1] = rgb[1] / 255;
      o[2] = rgb[2] / 255;
    };
    set(this.cols[0], d, 0, 1.05);
    set(this.cols[1], a1, 0.07, 1.15, 0.5);
    set(this.cols[2], a2, -0.09, 1.1, 0.44);
    set(this.cols[3], d, 0.02, 1, 0.16);
    set(this.cols[4], a1, 0.16, 0.9, 0.34);
  }

  /** dt seconds; speed ~1; swell 0..0.2; bright ~0.7. */
  render(dt, speed, swell, bright) {
    this.t += dt * speed;
    const t = this.t;
    if (this.gl) {
      const gl = this.gl;
      const u = this.u;
      gl.uniform1f(u.t, t);
      gl.uniform1f(u.aspect, this.w / this.h);
      gl.uniform1f(u.swell, swell);
      gl.uniform1f(u.bright, bright);
      for (let i = 0; i < 5; i++) gl.uniform3fv(u.c[i], this.cols[i]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }
    // 2D fallback: the same blobs as radial gradients (cheap at this size)
    const g = this.g2;
    const { w, h } = this;
    const css = (c, alpha) => `rgba(${Math.round(c[0] * 255 * bright)},${Math.round(c[1] * 255 * bright)},${Math.round(c[2] * 255 * bright)},${alpha})`;
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = css(this.cols[3], 1);
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 5; i++) {
      const x = (0.5 + 0.42 * Math.sin(t * (0.11 + 0.03 * i) + i * 1.9)) * w;
      const y = (1 - (0.5 + 0.4 * Math.cos(t * (0.087 + 0.025 * i) + i * 2.7))) * h;
      const r = (0.4 + 0.08 * Math.sin(t * 0.21 + i * 1.3)) * (1 + swell) * h * 1.6;
      const rg = g.createRadialGradient(x, y, 0, x, y, r);
      rg.addColorStop(0, css(this.cols[i], 0.9));
      rg.addColorStop(1, css(this.cols[i], 0));
      g.fillStyle = rg;
      g.fillRect(0, 0, w, h);
    }
  }
}
