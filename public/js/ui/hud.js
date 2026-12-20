// DOM overlay: the caption column (title, artist, album, year, hairline
// progress with times), the empty-state line, the status dot in the control
// strip and the small tooltip used by tonearm / scratch interactions.

import { fmtTime } from '../lib/util.js';

export class Hud {
  constructor() {
    const $ = (id) => document.getElementById(id);
    this.info = $('info');
    this.title = $('infoTitle');
    this.artist = $('infoArtist');
    this.album = $('infoAlbum');
    this.year = $('infoYear');
    this.fill = $('infoFill');
    this.pos = $('infoPos');
    this.dur = $('infoDur');
    this.empty = $('empty');
    this.dot = $('statusDot');
    this.tip = $('tip');
    this._sec = -1;
    this._durSec = -1;
    this._fillP = -1;
    this._trackId = undefined;
  }

  /** Publish the text column geometry as CSS variables (used by every overlay). */
  layout(L) {
    const st = document.documentElement.style;
    st.setProperty('--col-x', `${Math.round(L.info.x)}px`);
    st.setProperty('--col-w', `${Math.round(L.info.w)}px`);
    st.setProperty('--col-top', `${Math.round(L.info.y)}px`);
    st.setProperty('--col-bottom', `${Math.round(L.info.bottom)}px`);
    st.setProperty('--rec-x', `${Math.round(L.spindle.x)}px`);
    st.setProperty('--rec-y', `${Math.round(L.spindle.y)}px`);
    st.setProperty('--rec-r', `${Math.round(L.R)}px`);
    document.body.dataset.align = L.info.align;
  }

  setTrack(t) {
    const id = t ? t.id : null;
    if (id === this._trackId) {
      if (t) this.year.textContent = t.year || ''; // the same track with full details (after an MPRIS preview)
      return;
    }
    this._trackId = id;
    this.info.classList.toggle('none', !t);
    this.empty.classList.toggle('hidden', !!t);
    this.title.textContent = t ? t.name : '';
    this.title.title = t ? t.name : '';
    this.artist.textContent = t ? t.artists : '';
    this.album.textContent = t && t.album !== t.name ? t.album : '';
    this.year.textContent = t && t.year ? t.year : '';
    this.info.classList.remove('swap');
    void this.info.offsetWidth; // restart the fade-in
    this.info.classList.add('swap');
    this._durSec = -1;
  }

  progress(posMs, durMs) {
    const p = durMs > 0 ? Math.min(1, posMs / durMs) : 0;
    if (Math.abs(p - this._fillP) > 0.0015) { // ~0.7 px of the bar: no style churn every frame
      this._fillP = p;
      this.fill.style.transform = `scaleX(${p.toFixed(4)})`;
    }
    const sec = Math.floor(posMs / 1000);
    if (sec !== this._sec) {
      this._sec = sec;
      this.pos.textContent = fmtTime(posMs);
    }
    const ds = Math.floor(durMs / 1000);
    if (ds !== this._durSec) {
      this._durSec = ds;
      this.dur.textContent = fmtTime(durMs);
    }
  }

  /** state: 'offline' | 'idle' | 'live'; title text for hover. */
  status(state, label) {
    this.dot.dataset.state = state;
    this.dot.title = label;
    this.dot.setAttribute('aria-label', label);
  }

  showTip(x, y, text) {
    this.tip.textContent = text;
    this.tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -130%)`;
    this.tip.classList.remove('hidden');
  }

  hideTip() {
    this.tip.classList.add('hidden');
  }
}
