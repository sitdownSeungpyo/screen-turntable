// Night state: after 10 min paused / nothing playing with no input, the scene
// dims to near-black (the record stays faintly visible) and a small clock
// takes the caption's place. Any input or playback wakes it.

const NIGHT_AFTER_MS = 10 * 60 * 1000;

export class Night {
  constructor({ player, onChange }) {
    this.player = player;
    this.onChange = onChange;
    this.root = document.getElementById('night');
    this.clock = this.root.querySelector('.night-clock');
    this.active = false;
    this.lastActive = Date.now();
    setInterval(() => this.tick(), 1000);
  }

  noteInput() {
    this.lastActive = Date.now();
    if (this.active) this.set(false);
  }

  tick() {
    const p = this.player;
    if (p.isPlaying) {
      this.lastActive = Date.now();
      if (this.active) this.set(false);
    }
    if (!this.active && Date.now() - this.lastActive > NIGHT_AFTER_MS) this.set(true);
    if (this.active) this.renderClock();
  }

  renderClock() {
    const d = new Date();
    this.clock.textContent = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    // slow drift against burn-in (+-14 px over ~10 min), inside the column
    const t = Date.now() / 1000;
    const x = Math.sin((t / 600) * Math.PI * 2) * 14;
    const y = Math.cos((t / 780) * Math.PI * 2) * 14;
    this.clock.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }

  set(on) {
    this.active = on;
    this.root.classList.toggle('hidden', !on);
    document.body.classList.toggle('night', on);
    if (on) this.renderClock();
    this.onChange(on);
  }
}
