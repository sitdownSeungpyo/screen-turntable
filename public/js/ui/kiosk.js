// Long-running kiosk behaviour: idle cursor/chrome hiding (controls hidden
// until the pointer moves), Screen Wake Lock,
// and a very slow layout drift (+-6 px over ~10 min) against burn-in.

const IDLE_MS = 3000;

export class Kiosk {
  constructor({ stage, isBusy }) {
    this.stage = stage;
    this.isBusy = isBusy;
    this.idleTimer = null;
    this.lock = null;
    document.body.classList.add('idle');
    const onMove = () => this.wake();
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onMove, { passive: true });
    window.addEventListener('keydown', onMove);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.acquire();
    });
    this.acquire();
    setInterval(() => this.drift(), 5000);
    this.drift();
  }

  wake() {
    document.body.classList.remove('idle');
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.sleep(), IDLE_MS);
  }

  sleep() {
    if (this.isBusy()) {
      this.idleTimer = setTimeout(() => this.sleep(), IDLE_MS);
      return;
    }
    document.body.classList.add('idle');
  }

  async acquire() {
    if (!('wakeLock' in navigator) || document.hidden) return;
    if (this.lock && !this.lock.released) return;
    try {
      this.lock = await navigator.wakeLock.request('screen');
    } catch {
      this.lock = null; // not allowed (battery saver etc.); try again on next visibility change
    }
  }

  drift() {
    const t = Date.now() / 1000;
    const x = Math.sin((t / 600) * Math.PI * 2) * 6;
    const y = Math.sin((t / 840) * Math.PI * 2 + 1.3) * 6;
    this.stage.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)`;
  }
}
