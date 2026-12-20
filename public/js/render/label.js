// Centre label: the album art (or a plain colour label with the title when
// there is no art), a thin light ring and the spindle hole. Drawn into the
// rotating record bitmap, centred at (0, 0), radius `lr` px.

import { fitText, SANS } from './canvas.js';
import { rgbToHsl, hslToRgb, rgbCss } from '../lib/util.js';

export function drawLabel(g, lr, holeR, { art, palette, title, artist, px = 1 }) {
  g.save();
  g.beginPath();
  g.arc(0, 0, lr, 0, Math.PI * 2);
  g.clip();
  if (art) {
    const iw = art.naturalWidth || art.width;
    const ih = art.naturalHeight || art.height;
    const s = (2 * lr) / Math.min(iw, ih);
    g.drawImage(art, -(iw * s) / 2, -(ih * s) / 2, iw * s, ih * s);
  } else {
    const c = palette.dominant;
    const [h, s] = rgbToHsl(c[0], c[1], c[2]);
    g.fillStyle = rgbCss(hslToRgb(h, Math.min(0.55, s), 0.5));
    g.fillRect(-lr, -lr, lr * 2, lr * 2);
    g.fillStyle = '#ffffff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `800 ${Math.round(lr * 0.15)}px ${SANS}`;
    g.fillText(fitText(g, title || '', lr * 1.3), 0, lr * 0.4);
    g.fillStyle = 'rgba(255,255,255,0.75)';
    g.font = `600 ${Math.round(lr * 0.1)}px ${SANS}`;
    g.fillText(fitText(g, artist || '', lr * 1.1), 0, lr * 0.6);
  }
  g.restore();

  g.lineWidth = px * 1.5;
  g.strokeStyle = 'rgba(255,255,255,0.2)';
  g.beginPath();
  g.arc(0, 0, lr - px, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = '#0b0b0d';
  g.beginPath();
  g.arc(0, 0, holeR, 0, Math.PI * 2);
  g.fill();
}
