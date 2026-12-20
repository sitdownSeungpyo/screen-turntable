// Persisted user preferences (localStorage).

import { Emitter } from './lib/util.js';

const DEFAULTS = { rpm: 33, delay: 180, quality: 'high' };
const PREFIX = 'lp.pref.';

class Prefs extends Emitter {
  get(key) {
    try {
      const raw = localStorage.getItem(PREFIX + key);
      if (raw !== null) return JSON.parse(raw);
    } catch {
      // Unreadable value: use the default below.
    }
    return DEFAULTS[key];
  }
  set(key, value) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch {
      // Storage full or blocked: keep the in-memory change only.
    }
    this.emit('change', { key, value });
  }
}

export const prefs = new Prefs();
