// Settings: a glass card above the control pill (opened from its settings icon).

import { prefs } from '../prefs.js';

export class Settings {
  /** actions: {logout(), resetClientId(), statusText() -> string, isDemo} */
  constructor(actions) {
    this.actions = actions;
    this.root = document.getElementById('settings');
    this.gear = document.getElementById('gearBtn');
    this.open = false;
    this.root.innerHTML = `
      <div class="st-card glass" role="dialog" aria-label="설정">
        <div class="st-head"><h2>설정</h2><button type="button" class="st-x">닫기</button></div>
        <label class="st-row">
          <span>화면 지연 보정 <b id="stDelayVal"></b></span>
          <input id="stDelay" type="range" min="0" max="600" step="10" />
          <small>블루투스 스피커와 화면이 어긋나면 조절하세요. 키보드의 [ 와 ] 로도 바꿀 수 있어요.</small>
        </label>
        <div class="st-row">
          <span>화질</span>
          <div class="st-seg" role="radiogroup">
            <button type="button" data-q="high" role="radio">높음</button>
            <button type="button" data-q="low" role="radio">절전</button>
          </div>
        </div>
        <div class="st-row st-status" id="stStatus"></div>
        <div class="st-actions">
          <button type="button" id="stLogout"></button>
          <button type="button" id="stReset">Client ID 재설정</button>
        </div>
        <small class="st-ver" id="stVer"></small>
      </div>`;
    const $ = (s) => this.root.querySelector(s);
    this.delay = $('#stDelay');
    this.delayVal = $('#stDelayVal');
    this.status = $('#stStatus');
    $('#stLogout').textContent = actions.isDemo ? '데모 종료' : '로그아웃';
    if (actions.isDemo) $('#stReset').hidden = true;
    this.delay.addEventListener('input', () => prefs.set('delay', Number(this.delay.value)));
    this.root.querySelectorAll('[data-q]').forEach((b) =>
      b.addEventListener('click', () => {
        prefs.set('quality', b.dataset.q);
        this.sync();
      }),
    );
    $('#stLogout').addEventListener('click', () => actions.logout());
    $('#stReset').addEventListener('click', () => actions.resetClientId());
    $('.st-x').addEventListener('click', () => this.toggle(false));
    this.gear.addEventListener('click', () => this.toggle());
    this.root.addEventListener('pointerdown', (e) => {
      if (e.target === this.root) this.toggle(false);
    });
    fetch('/api/health', { cache: 'no-store' })
      .then((r) => r.json())
      .then((h) => {
        if (h && typeof h.version === 'string') $('#stVer').textContent = `LP 턴테이블 v${h.version}`;
      })
      .catch(() => {});
    prefs.on('change', () => this.sync());
    this.sync();
  }

  sync() {
    const d = prefs.get('delay');
    this.delay.value = String(d);
    this.delayVal.textContent = `${d} ms`;
    const q = prefs.get('quality');
    this.root.querySelectorAll('[data-q]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.q === q)));
    this.status.textContent = this.actions.statusText();
  }

  toggle(force) {
    this.open = force === undefined ? !this.open : force;
    this.root.classList.toggle('hidden', !this.open);
    document.body.classList.toggle('settings-open', this.open);
    if (this.open) this.sync();
  }
}
