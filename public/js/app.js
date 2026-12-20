// Main turntable app: wires player, audio feed, theme, deck, renderer, UI
// and input. The controller actions here are shared by pointer, keyboard,
// crate and the control strip.

import { SpotifyPlayer, isRestriction } from './player.js';
import { createSpotifyApi } from './spotify.js';
import { getAccessToken, authEvents, logout, resetClientId, hasScope, beginLogin } from './auth.js';
import { DemoPlayer, SyntheticAudio } from './demo.js';
import { AudioFeed } from './audio-ws.js';
import { Theme } from './theme.js';
import { Deck } from './deck.js';
import { prefs } from './prefs.js';
import { Renderer } from './render/renderer.js';
import { installPointer } from './interact/pointer.js';
import { Hud } from './ui/hud.js';
import { Crate } from './ui/crate.js';
import { Settings } from './ui/settings.js';
import { Night } from './ui/night.js';
import { Kiosk } from './ui/kiosk.js';
import { Strip } from './ui/strip.js';
import { Notice } from './ui/notice.js';
import { PlaylistMenu } from './ui/playlist-menu.js';
import { toast } from './ui/toast.js';
import { clamp } from './lib/util.js';
import { POLL } from './lib/schedule.js';

const DENIED_MSG = '이 Spotify 계정에 권한이 없어요. 개발자 대시보드 User Management에 계정을 추가했는지 확인해 주세요.';
const AUTH_FAILS_TO_RELOGIN = 3; // consecutive 401 polls before asking to log in again

const STATUS_LABEL = {
  offline: '오디오 헬퍼 연결 끊김',
  idle: '오디오 대기 중 (소리 없음)',
  live: '오디오 수신 중',
};

export class App {
  constructor({ demo = false, empty = false, noscope = false, mpris = false } = {}) {
    this.demo = demo;
    // Demo state is fake, so the real desktop app's MPRIS events only apply with ?demo=1&mpris=1 (testing).
    this.useMpris = !demo || mpris;
    this.player = demo
      ? new DemoPlayer({ empty, noscope })
      : new SpotifyPlayer(createSpotifyApi((force, staleToken) => getAccessToken(force, staleToken)), { hasScope });
    const wsProto = location.protocol === 'https:' ? 'wss' : 'ws';
    this.feed = new AudioFeed(`${wsProto}://${location.host}/ws`);
    this.synth = demo ? new SyntheticAudio(this.feed, this.player) : null;
    this.theme = new Theme();
    this.deck = new Deck(prefs.get('rpm'));
    this.canvas = document.getElementById('scene');
    this.stage = document.getElementById('stage');
    this.hud = new Hud();
    this.renderer = new Renderer({
      canvas: this.canvas, deck: this.deck, player: this.player, feed: this.feed, theme: this.theme, prefs,
    });
    this.renderer.onLayout = (L) => this.hud.layout(L);
    this.hud.layout(this.renderer.L);
    this.renderer.onFrame = (now, pos, dur) => this.hud.progress(pos, dur);
    this._netDown = false;
    this._denied = false;
    this._authFails = 0;
  }

  /** Login no longer works: back to the onboarding page with a message. */
  _relogin() {
    this.player.stop();
    logout();
    location.replace('/?expired=1');
  }

  start() {
    const { player, feed, hud } = this;
    document.body.classList.add('app-on');
    if (this.demo) document.getElementById('demoBadge').classList.remove('hidden');

    player.on('state', () => {
      if (this._first !== false) {
        this._first = false;
        hud.setTrack(player.track);
      }
    });
    player.on('track', (t) => hud.setTrack(t));
    player.on('error', (msg) => toast(msg));
    player.on('info', (msg) => toast(msg));
    this.notice = new Notice({
      gate: player.gate,
      relogin: () => (this.demo ? toast('데모에서는 로그인하지 않아요') : beginLogin()),
    });
    player.on('scope', () => this.notice.showScope());
    this.plMenu = new PlaylistMenu({ player });
    try {
      const msg = sessionStorage.getItem('lp.notice');
      sessionStorage.removeItem('lp.notice');
      if (msg) toast(msg, { ms: 6000 });
    } catch {
      // storage unavailable
    }
    player.on('online', () => {
      this._netDown = false;
      this._denied = false;
      this._authFails = 0;
    });
    player.on('pollError', (e) => {
      if (e.status === 401) {
        if (!this.demo && ++this._authFails >= AUTH_FAILS_TO_RELOGIN) this._relogin();
        return;
      }
      this._authFails = 0;
      if (e.status === 403 && !isRestriction(e)) {
        // Shown once until a poll succeeds again, not every 3 s.
        if (!this._denied) {
          this._denied = true;
          toast(DENIED_MSG, { ms: 8000 });
        }
        return;
      }
      // 429: the persistent notice line shows the block and its remaining time.
      if (e.status === 0 && !this._netDown) {
        this._netDown = true;
        toast('네트워크 연결을 확인해 주세요.');
      }
    });
    authEvents.on('logout', () => location.replace('/?expired=1'));

    feed.on('status', () => {
      this._status();
      this._audioHint();
    });
    if (this.useMpris) feed.on('mpris', (ev) => player.applyMpris(ev));
    setInterval(() => this._status(), 1000);
    this._status();
    feed.connect();
    if (this.synth) this.synth.start();

    this.crate = new Crate({
      player,
      loadFromCrate: (fn) => this.loadFromCrate(fn),
      getLayout: () => this.renderer.L,
      onOpenChange: () => this.renderer.noteInput(),
    });
    this.settings = new Settings({
      isDemo: this.demo,
      logout: () => {
        if (!this.demo) logout();
        location.replace('/');
      },
      resetClientId: () => {
        resetClientId();
        location.replace('/');
      },
      statusText: () => {
        const d = player.state.device;
        const audio = STATUS_LABEL[feed.status()] + (feed.syntheticActive ? ' (데모 합성 오디오)' : '');
        return `오디오: ${audio}\n기기: ${d ? d.name : '없음'}${d && d.volume !== null ? ` (볼륨 ${d.volume})` : ''}`;
      },
    });
    this.night = new Night({
      player,
      onChange: (on) => {
        this.renderer.night = on;
        player.setNight(on);
      },
    });
    this.kiosk = new Kiosk({ stage: this.stage, isBusy: () => this.crate.isOpen || this.settings.open || this.plMenu.open });

    this.strip = new Strip(this);

    installPointer(this.canvas, this);
    const noteInput = () => {
      this.renderer.noteInput();
      this.night.noteInput();
    };
    window.addEventListener('pointermove', noteInput, { passive: true });
    window.addEventListener('pointerdown', noteInput, { passive: true });
    window.addEventListener('wheel', noteInput, { passive: true });
    window.addEventListener('keydown', (e) => {
      noteInput();
      this.onKey(e);
    });

    // A reload during a rate-limit block must not fire requests: read the helper's block first.
    const ready = this.demo ? Promise.resolve() : player.gate.syncFromHelper();
    ready.then(() => player.start());
    this.renderer.start();
  }

  /**
   * Helper audio switched silent <-> sound (held for POLL.AUDIO_DEBOUNCE_MS): something probably started,
   * paused or changed track, so look once (the player rate-limits these to one per 5 s).
   */
  _audioHint() {
    const s = this.feed.status();
    if (s === 'offline') return;
    if (this._hintState === undefined) {
      this._hintState = s;
      return;
    }
    clearTimeout(this._hintTimer);
    if (s === this._hintState) return;
    this._hintTimer = setTimeout(() => {
      if (this.feed.status() !== s) return;
      this._hintState = s;
      this.player.hint();
    }, POLL.AUDIO_DEBOUNCE_MS);
  }

  _status() {
    const s = this.feed.status();
    let label = STATUS_LABEL[s];
    if (this.feed.syntheticActive) label += ' (데모 합성 오디오)';
    this.hud.status(s, label);
  }

  // ---- actions -------------------------------------------------------------

  /** Cue lever / Space: lift-pause in place, or lower-resume. */
  cue() {
    const { player, deck } = this;
    if (!player.track) {
      player.play();
      return;
    }
    if (player.isPlaying) player.pause();
    else {
      deck.arm.restPinned = false;
      player.play();
    }
  }

  seekBy(ms) {
    const p = this.player;
    if (!p.track) return;
    p.seek(p.progressAt() + ms);
  }

  /** Swipe / N / P: the record slides off, the next one slides in. */
  fling(direction, vec) {
    const { player, deck } = this;
    if (!player.track) {
      toast('재생 중인 음악이 없어요');
      return;
    }
    const now = performance.now();
    deck.startSwap('fling', vec, { x: -vec.x, y: -vec.y }, this.renderer.shownKey, now);
    const p = direction === 'next' ? player.next() : player.previous();
    p.finally(() => deck.swapApiDone(performance.now()));
  }

  skip(dir) {
    this.fling(dir > 0 ? 'next' : 'prev', dir > 0 ? { x: -1, y: 0 } : { x: 1, y: 0 });
  }

  /** A record chosen from the crate: old one leaves to the right, the new one comes from the crate (left). */
  loadFromCrate(fn) {
    const { deck } = this;
    deck.startSwap('crate', { x: 0.8, y: -0.6 }, { x: 0, y: 1 }, this.renderer.shownKey, performance.now());
    Promise.resolve()
      .then(fn)
      .finally(() => deck.swapApiDone(performance.now()));
  }

  toggleRpm() {
    const sel = this.deck.rpmSel === 45 ? 33 : 45;
    this.deck.setRpm(sel);
    prefs.set('rpm', sel);
    if (this.strip) this.strip.sync();
    toast(sel === 45 ? '45 회전' : '33⅓ 회전');
  }

  volumeBy(d) {
    const p = this.player;
    if (!p.supportsVolume) {
      toast('이 기기는 볼륨 조절을 지원하지 않아요');
      return;
    }
    const v = clamp((p.volume ?? 50) + d, 0, 100);
    p.setVolume(v);
    toast(`볼륨 ${v}`);
  }

  delayBy(d) {
    const v = clamp(prefs.get('delay') + d, 0, 600);
    prefs.set('delay', v);
    toast(`화면 지연 보정 ${v} ms`);
  }

  /** Helper window API: mode null reads the state, else 'add' | 'remove' | 'toggle'. {fullscreen} or null. */
  async _windowApi(mode) {
    // Only the launcher's --app window (display-mode standalone, also while WM-fullscreen) is the helper's
    // window; a normal browser tab must not toggle the kiosk window.
    if (!matchMedia('(display-mode: standalone)').matches) return null;
    try {
      const r = mode
        ? await fetch('/api/window/fullscreen', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }),
        })
        : await fetch('/api/window', { cache: 'no-store' });
      const j = await r.json();
      return j && j.ok ? j : null;
    } catch {
      return null;
    }
  }

  /**
   * Fullscreen through the helper, which asks the X11 window manager (Chrome's own fullscreen leaves GNOME's
   * top bar and dock showing); the Fullscreen API when the helper can't (normal browser tab, no X display).
   */
  async toggleFullscreen() {
    if (this._fsBusy) return;
    this._fsBusy = true;
    try {
      const s = await this._windowApi('toggle');
      if (s) {
        if (this.strip) this.strip.setFullscreen(s.fullscreen);
        return;
      }
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      else await document.documentElement.requestFullscreen().catch(() => toast('전체 화면으로 전환할 수 없어요'));
    } finally {
      this._fsBusy = false;
    }
  }

  /** Re-read the real fullscreen state for the control strip button. */
  async refreshFullscreen() {
    if (this._fsBusy) return;
    const s = await this._windowApi(null);
    if (this._fsBusy || !this.strip) return;
    this.strip.setFullscreen(s ? s.fullscreen : !!document.fullscreenElement);
  }

  onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    // Typing in a text field (crate search) must not trigger shortcuts.
    if (t && t.closest && t.closest('input[type="text"], input[type="search"], textarea, select, [contenteditable="true"]')) return;
    if (this.settings.open && e.key === 'Escape') {
      this.settings.toggle(false);
      e.preventDefault();
      return;
    }
    if (this.plMenu.open && e.key === 'Escape') {
      this.plMenu.toggle(false);
      e.preventDefault();
      return;
    }
    if (this.crate.onKey(e)) {
      e.preventDefault();
      return;
    }
    // e.code keeps shortcuts working with the Korean IME layout active.
    let handled = true;
    switch (e.code) {
      case 'Space':
        if (!e.repeat) this.cue();
        break;
      case 'ArrowLeft':
        this.seekBy(-10000);
        break;
      case 'ArrowRight':
        this.seekBy(10000);
        break;
      case 'ArrowUp':
        this.volumeBy(5);
        break;
      case 'ArrowDown':
        this.volumeBy(-5);
        break;
      case 'KeyN':
        if (!e.repeat) this.skip(1);
        break;
      case 'KeyP':
        if (!e.repeat) this.skip(-1);
        break;
      case 'KeyC':
        this.crate.toggle();
        break;
      case 'KeyR':
        if (!e.repeat) this.toggleRpm();
        break;
      case 'KeyF':
        this.toggleFullscreen();
        break;
      case 'KeyL':
        if (!e.repeat) this.player.toggleSaved();
        break;
      case 'BracketLeft':
        this.delayBy(-10);
        break;
      case 'BracketRight':
        this.delayBy(10);
        break;
      default:
        handled = false;
    }
    if (handled) e.preventDefault();
  }
}
