// Control strip under the caption: previous / play-pause / next, 좋아요,
// 플레이리스트에 추가, 33 / 45, volume, record box, settings, status dot. Hidden while idle (kiosk.js
// toggles body.idle); every action goes through the App controller.

import { toast } from './toast.js';

const NO_VOLUME = '이 기기는 볼륨 조절을 지원하지 않아요';

export class Strip {
  constructor(app) {
    this.app = app;
    const $ = (id) => document.getElementById(id);
    this.play = $('playBtn');
    this.rpm = $('rpmBtn');
    this.vol = $('volRange');
    this._dragging = false;
    $('prevBtn').addEventListener('click', () => app.skip(-1));
    $('nextBtn').addEventListener('click', () => app.skip(1));
    this.like = $('likeBtn');
    this.like.addEventListener('click', () => app.player.toggleSaved());
    $('addBtn').addEventListener('click', () => app.plMenu.toggle());
    app.player.on('saved', () => this.sync());
    this.play.addEventListener('click', () => app.cue());
    this.fs = $('fsBtn');
    this.fs.addEventListener('click', () => app.toggleFullscreen());
    // The window manager can change fullscreen behind the page's back (launcher, keyboard), so re-read it:
    // every 3 s while the strip is visible, after resizes, and on Fullscreen API changes (fallback path).
    const refresh = () => app.refreshFullscreen();
    document.addEventListener('fullscreenchange', refresh);
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(refresh, 400);
    });
    setInterval(() => {
      if (!document.hidden && !document.body.classList.contains('idle')) refresh();
    }, 3000);
    refresh();
    this.rpm.addEventListener('click', () => {
      app.toggleRpm();
      this.sync();
    });
    this.vol.addEventListener('pointerdown', (e) => {
      if (!app.player.supportsVolume) {
        e.preventDefault();
        toast(NO_VOLUME);
        return;
      }
      this._dragging = true;
    });
    const release = () => {
      this._dragging = false;
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    this.vol.addEventListener('input', () => {
      if (!app.player.supportsVolume) return;
      app.player.setVolume(Number(this.vol.value));
    });
    this.vol.addEventListener('wheel', (e) => {
      e.preventDefault();
      app.volumeBy(e.deltaY < 0 ? 2 : -2);
    }, { passive: false });
    app.player.on('state', () => this.sync());
    this.sync();
  }

  setFullscreen(on) {
    this.fs.classList.toggle('on', on);
    this.fs.setAttribute('aria-label', on ? '전체 화면 끝내기 (F)' : '전체 화면');
    this.fs.title = on ? '전체 화면 끝내기 (F)' : '전체 화면 (F)';
  }

  sync() {
    const p = this.app.player;
    const playing = p.isPlaying;
    this.play.classList.toggle('playing', playing);
    this.play.setAttribute('aria-label', playing ? '일시정지' : '재생');
    const saved = p.isSaved === true;
    this.like.classList.toggle('on', saved);
    this.like.setAttribute('aria-pressed', String(saved));
    this.like.setAttribute('aria-label', saved ? '좋아요 취소' : '좋아요');
    const sel = this.app.deck.rpmSel;
    this.rpm.querySelectorAll('[data-r]').forEach((s) => s.classList.toggle('on', Number(s.dataset.r) === sel));
    this.rpm.setAttribute('aria-label', `회전 속도 ${sel === 45 ? '45' : '33⅓'}`);
    const supported = p.supportsVolume;
    this.vol.classList.toggle('off', !supported);
    this.vol.setAttribute('aria-disabled', String(!supported));
    if (!this._dragging && p.volume !== null) this.vol.value = String(p.volume);
    this.vol.style.setProperty('--v', `${p.volume === null ? 0 : p.volume}%`);
  }
}
