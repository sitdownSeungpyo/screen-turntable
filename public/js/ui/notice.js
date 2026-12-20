// Small persistent glass lines above the control pill: the Spotify rate-limit
// block with its remaining time, and the "log in again for new permissions"
// prompt. Stay visible while the pill hides (idle kiosk).

/** "5시간 5분" / "12분" / "40초" (minutes rounded up). */
export function fmtRemaining(ms) {
  const sec = Math.max(1, Math.ceil(ms / 1000));
  if (sec < 60) return `${sec}초`;
  const min = Math.ceil(sec / 60);
  if (min < 60) return `${min}분`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}시간 ${m}분` : `${h}시간`;
}

export class Notice {
  /** {gate: RateGate|null, relogin()} */
  constructor({ gate, relogin }) {
    this.gate = gate;
    this.root = document.getElementById('notice');
    this.root.innerHTML = `
      <div class="nt-line glass nt-rate hidden" role="status">
        <span class="nt-dot" aria-hidden="true"></span><span class="nt-text"></span>
      </div>
      <div class="nt-line glass nt-scope hidden" role="alert">
        <span class="nt-text">새 기능을 쓰려면 다시 로그인해 주세요</span>
        <button type="button" class="nt-go">다시 로그인</button>
        <button type="button" class="nt-later" aria-label="닫기">나중에</button>
      </div>`;
    this.rate = this.root.querySelector('.nt-rate');
    this.rateText = this.rate.querySelector('.nt-text');
    this.scope = this.root.querySelector('.nt-scope');
    this.scope.querySelector('.nt-go').addEventListener('click', () => relogin());
    this.scope.querySelector('.nt-later').addEventListener('click', () => this.scope.classList.add('hidden'));
    this.timer = null;
    if (gate) gate.on('change', () => this.tick());
    this.tick();
  }

  tick() {
    const ms = this.gate ? this.gate.remaining() : 0;
    const on = ms > 0;
    this.rate.classList.toggle('hidden', !on);
    document.body.classList.toggle('sp-blocked', on);
    clearTimeout(this.timer);
    if (!on) return;
    this.rateText.textContent = `Spotify 요청 한도 대기 중 · 약 ${fmtRemaining(ms)} 뒤 다시 연결돼요`;
    this.timer = setTimeout(() => this.tick(), Math.min(1000, ms));
  }

  showScope() {
    this.scope.classList.remove('hidden');
  }
}
