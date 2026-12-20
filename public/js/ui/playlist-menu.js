// "플레이리스트에 추가": a small glass list of the user's own playlists above
// the control pill (from the cached /me/playlists pages); one click adds the
// current track.

import { blockedMessage, friendlyError } from '../player.js';
import { toast } from './toast.js';

export class PlaylistMenu {
  constructor({ player }) {
    this.player = player;
    this.root = document.getElementById('plmenu');
    this.open = false;
    this.busy = false;
    this.root.innerHTML = `
      <div class="pm-card glass" role="dialog" aria-label="플레이리스트에 추가">
        <div class="pm-head"><b>플레이리스트에 추가</b><span class="pm-track"></span></div>
        <div class="pm-list" role="list"></div>
      </div>`;
    this.list = this.root.querySelector('.pm-list');
    this.trackEl = this.root.querySelector('.pm-track');
    this.root.addEventListener('pointerdown', (e) => {
      if (e.target === this.root) this.toggle(false);
    });
    this.list.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-i]');
      if (b && this.items) this._add(this.items[Number(b.dataset.i)]);
    });
  }

  toggle(force) {
    const on = force === undefined ? !this.open : force;
    if (on === this.open) return;
    if (on) {
      const p = this.player;
      if (!p.track || p.track.isLocal) {
        toast('추가할 곡이 없어요');
        return;
      }
      if (p.blockedMs > 0) {
        toast(blockedMessage(p.blockedMs));
        return;
      }
      if (!p.hasScope('playlist-modify-private') || !p.hasScope('playlist-modify-public')) {
        p.emit('scope');
        return;
      }
    }
    this.open = on;
    this.root.classList.toggle('hidden', !on);
    document.body.classList.toggle('plmenu-open', on);
    if (on) this._load();
  }

  _msg(text) {
    this.items = null;
    this.list.textContent = '';
    const m = document.createElement('div');
    m.className = 'pm-msg';
    m.textContent = text;
    this.list.appendChild(m);
  }

  async _load() {
    this.trackEl.textContent = this.player.track ? this.player.track.name : '';
    this._msg('불러오는 중…');
    try {
      const items = await this.player.ownPlaylists();
      if (!this.open) return;
      if (!items.length) {
        this._msg('내가 만든 플레이리스트가 없어요');
        return;
      }
      this.items = items;
      this.list.textContent = '';
      items.forEach((pl, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.i = String(i);
        b.setAttribute('role', 'listitem');
        const art = document.createElement('span');
        art.className = 'pm-art';
        if (pl.image) art.style.backgroundImage = `url("${pl.image.replace(/"/g, '%22')}")`;
        const name = document.createElement('span');
        name.className = 'pm-name';
        name.textContent = pl.name;
        const n = document.createElement('small');
        n.textContent = `${pl.total}곡`;
        b.append(art, name, n);
        this.list.appendChild(b);
      });
    } catch (e) {
      if (this.open) this._msg(friendlyError(e));
    }
  }

  async _add(pl) {
    if (!pl || this.busy) return;
    this.busy = true;
    try {
      if (await this.player.addCurrentToPlaylist(pl)) this.toggle(false);
    } finally {
      this.busy = false;
    }
  }
}
