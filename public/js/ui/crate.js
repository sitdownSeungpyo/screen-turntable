// "레코드 상자": a glass sheet sliding up from the bottom with a row of
// rounded covers (focused one bigger, picked one lifted). Flip with wheel /
// horizontal drag / arrow keys; click the focused cover to pick it up, then
// "턴테이블에 올리기" or drag it up onto the record.
// "검색" tab: one Spotify search per query (debounced, min 2 chars, cached),
// results grouped 곡 / 앨범 / 아티스트 / 플레이리스트 in the same sleeve row.

import { proxied } from '../spotify.js';
import { hashString } from '../lib/util.js';
import { POLL } from '../lib/schedule.js';
import { friendlyError, blockedMessage } from '../player.js';

const TABS = [
  ['queue', '지금 대기열'],
  ['playlists', '내 플레이리스트'],
  ['liked', '좋아요 표시한 곡'],
  ['recent', '최근 재생'],
  ['search', '검색'],
];
const GROUPS = [
  ['track', '곡'],
  ['album', '앨범'],
  ['artist', '아티스트'],
  ['playlist', '플레이리스트'],
];
const WINDOW = 9; // sleeves rendered on each side of the focus
const SEARCH_DEBOUNCE_MS = 500;
const SEARCH_MIN_CHARS = 2;

export class Crate {
  /** app: {player, loadFromCrate(fn), getLayout(), onOpenChange(open)} */
  constructor(app) {
    this.app = app;
    this.player = app.player;
    this.root = document.getElementById('crate');
    this.handle = document.getElementById('crateHandle');
    this.isOpen = false;
    this.tab = 'queue';
    this.views = {};
    this.sub = null; // track list view of a playlist
    this.selected = false;
    this.els = new Map();
    this._wheelAcc = 0;
    // search: q = query of the shown results, results = {track, album, artist, playlist}
    this.srch = { q: '', results: null, group: 'track', timer: null, ctrl: null, seq: 0 };
    this._build();
    this.handle.addEventListener('click', () => this.toggle());
    this.player.on('track', () => {
      if (this.isOpen && this.tab === 'queue' && !this.sub) this.load('queue', true);
      else if (this.views.queue) this.views.queue.loadedAt = 0;
    });
  }

  _build() {
    this.root.innerHTML = `
      <div class="crate-shade" aria-hidden="true"></div>
      <div class="crate-panel glass">
        <div class="crate-top">
          <div class="crate-tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}">${l}</button>`).join('')}</div>
          <button type="button" class="crate-close" title="Esc">닫기</button>
        </div>
        <div class="crate-search hidden">
          <label class="cs-field">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" /><path d="M15 15l4.5 4.5" /></svg>
            <input type="search" class="cs-input" placeholder="곡, 앨범, 아티스트 검색" aria-label="Spotify 검색"
              enterkeyhint="search" autocomplete="off" spellcheck="false" maxlength="100" />
          </label>
          <div class="cs-groups" role="tablist">${GROUPS.map(([k, l]) => `<button type="button" role="tab" data-group="${k}">${l}<span></span></button>`).join('')}</div>
        </div>
        <div class="crate-sub hidden">
          <button type="button" class="crate-back">플레이리스트 목록</button>
          <span class="crate-subtitle"></span>
          <button type="button" class="crate-whole">통째로 재생</button>
        </div>
        <div class="crate-stage">
          <div class="crate-row"></div>
          <div class="crate-msg"></div>
        </div>
        <div class="crate-detail" aria-live="polite">
          <div class="cd-text"><div class="cd-title"></div><div class="cd-sub"></div></div>
          <div class="cd-actions"></div>
        </div>
      </div>`;
    const $ = (s) => this.root.querySelector(s);
    this.panel = $('.crate-panel');
    this.row = $('.crate-row');
    this.stage = $('.crate-stage');
    this.msg = $('.crate-msg');
    this.subBar = $('.crate-sub');
    this.cdTitle = $('.cd-title');
    this.cdSub = $('.cd-sub');
    this.cdActions = $('.cd-actions');
    this.searchBar = $('.crate-search');
    this.input = $('.cs-input');
    this.input.addEventListener('input', () => this._onSearchInput());
    this.input.addEventListener('keydown', (e) => this._onSearchKey(e));
    this.root.querySelectorAll('[data-group]').forEach((b) => b.addEventListener('click', () => this.setGroup(b.dataset.group)));
    this.root.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => this.setTab(b.dataset.tab)));
    $('.crate-close').addEventListener('click', () => this.close());
    $('.crate-back').addEventListener('click', () => this.back());
    $('.crate-whole').addEventListener('click', () => this.sub && this._playPlaylist(this.sub.playlist));
    this.stage.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });
    this.stage.addEventListener('pointerdown', (e) => this._onDown(e));
    this.cdActions.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-act]');
      if (b) this._act(b.dataset.act);
    });
  }

  // ---- open / close ------------------------------------------------------

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  open() {
    if (this.isOpen) return;
    this.isOpen = true;
    this.root.classList.add('open');
    this.root.setAttribute('aria-hidden', 'false');
    document.body.classList.add('crate-open');
    this.app.onOpenChange(true);
    this.setTab(this.tab, true);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.selected = false;
    // Focus must not stay in the hidden search field (it would swallow the global shortcuts).
    if (document.activeElement === this.input) this.input.blur();
    this.root.classList.remove('open');
    this.root.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('crate-open');
    this.app.onOpenChange(false);
  }

  setTab(tab, opening = false) {
    this.tab = tab;
    this.sub = null;
    this.selected = false;
    this.root.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    if (tab === 'search') {
      if (!this.views.search) {
        this.views.search = { kind: 'search', items: [], next: null, focus: 0, loading: false, error: null, loadedAt: 0 };
      }
      this._clearRow();
      this.render();
      requestAnimationFrame(() => this.isOpen && this.tab === 'search' && this.input.focus({ preventScroll: true }));
      return;
    }
    if (document.activeElement === this.input) this.input.blur();
    const v = this.views[tab];
    // Lists are fetched only while the box is open, at most once per POLL.LIBRARY_CACHE_MS.
    const stale = !v || v.error || Date.now() - v.loadedAt > POLL.LIBRARY_CACHE_MS;
    if (stale && (opening || !v || !v.loading)) this.load(tab, true);
    this._clearRow();
    this.render();
  }

  // ---- search ----------------------------------------------------------------

  _onSearchInput() {
    clearTimeout(this.srch.timer);
    const q = this.input.value.trim();
    if (q.length < SEARCH_MIN_CHARS) {
      this._cancelSearch();
      this._showResults('', null);
      return;
    }
    this.srch.timer = setTimeout(() => this.runSearch(q), SEARCH_DEBOUNCE_MS);
  }

  _onSearchKey(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(this.srch.timer);
      const q = this.input.value.trim();
      if (q.length >= SEARCH_MIN_CHARS) this.runSearch(q, true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (this.input.value) {
        this.input.value = '';
        this._onSearchInput();
      } else this.input.blur();
    } else if (e.key === 'ArrowDown') {
      // hand the keyboard to the result row (arrow keys flip, Enter picks)
      e.preventDefault();
      this.input.blur();
    }
  }

  _cancelSearch() {
    this.srch.seq++;
    if (this.srch.ctrl) this.srch.ctrl.abort();
    this.srch.ctrl = null;
  }

  /** One request per query; a newer query cancels the one in flight. */
  async runSearch(q, force = false) {
    const v = this.views.search;
    if (!v || (!force && q === this.srch.q && this.srch.results && !v.error)) return;
    this._cancelSearch();
    if (this.player.blockedMs > 0) {
      v.loading = false;
      v.error = blockedMessage(this.player.blockedMs);
      this.render();
      return;
    }
    const seq = this.srch.seq;
    const ctrl = new AbortController();
    this.srch.ctrl = ctrl;
    v.loading = true;
    v.error = null;
    v.items = [];
    this._clearRow();
    this.render();
    try {
      const res = await this.player.search(q, ctrl.signal);
      if (seq !== this.srch.seq) return;
      this._showResults(q, res);
    } catch (e) {
      if (seq !== this.srch.seq || e.reason === 'ABORTED') return;
      v.loading = false;
      v.error = friendlyError(e);
      this.render();
    } finally {
      if (this.srch.ctrl === ctrl) this.srch.ctrl = null;
    }
  }

  _showResults(q, res) {
    const v = this.views.search;
    this.srch.q = q;
    this.srch.results = res;
    if (!v) return;
    v.loading = false;
    v.error = null;
    v.loadedAt = Date.now();
    // keep the chosen group unless it came back empty
    if (res && !res[this.srch.group].length) {
      const first = GROUPS.find(([k]) => res[k].length);
      if (first) this.srch.group = first[0];
    }
    this.setGroup(this.srch.group);
  }

  setGroup(g) {
    const v = this.views.search;
    this.srch.group = g;
    if (v) {
      v.items = this.srch.results ? this.srch.results[g] : [];
      v.focus = 0;
    }
    this.selected = false;
    this._clearRow();
    this.render();
  }

  get view() {
    return this.sub || this.views[this.tab];
  }

  // ---- data ----------------------------------------------------------------

  _fetch(kind, offset, playlist) {
    if (kind === 'search') return Promise.resolve({ items: this.views.search ? this.views.search.items : [], next: null });
    const p = this.player;
    if (kind === 'queue') return p.getQueue();
    if (kind === 'playlists') return p.getPlaylists(offset);
    if (kind === 'liked') return p.getLiked(offset);
    if (kind === 'recent') return p.getRecent();
    return p.getPlaylistTracks(playlist, offset);
  }

  async load(kind, reset, playlist) {
    const isSub = kind === 'tracks';
    let v = isSub ? this.sub : this.views[kind];
    if (!v || reset) {
      v = { kind, items: [], next: 0, focus: v ? v.focus : 0, loading: false, error: null, loadedAt: 0, playlist };
      if (isSub) this.sub = v;
      else this.views[kind] = v;
    }
    if (v.loading || v.next === null) return;
    v.loading = true;
    v.error = null;
    this.render();
    try {
      const res = await this._fetch(kind, v.next, v.playlist);
      v.items = v.items.concat(res.items);
      v.next = res.next;
      v.loadedAt = Date.now();
      if (kind === 'queue') v.focus = 0;
    } catch (e) {
      v.error = e.reason === 'NOT_OWN' ? 'not_own' : e.message || '불러오지 못했어요';
    } finally {
      v.loading = false;
    }
    v.focus = Math.min(v.focus, Math.max(0, this._count(v) - 1));
    if (this.view === v) this.render();
  }

  _count(v) {
    return v.items.length + (v.next !== null && v.items.length ? 1 : 0);
  }

  _item(v, i) {
    if (i < v.items.length) return v.items[i];
    if (i === v.items.length && v.next !== null) {
      if (!v.moreItem) v.moreItem = { kind: 'more', name: '더 보기', sub: '' };
      return v.moreItem;
    }
    return null;
  }

  // ---- render ----------------------------------------------------------------

  _clearRow() {
    this.row.textContent = '';
    this.els.clear();
  }

  _sleeveEl(it, i) {
    const el = document.createElement('div');
    el.className = `sleeve${it.kind === 'more' ? ' more' : ''}${it.kind === 'playlist' ? ' playlist' : ''}${it.kind === 'artist' ? ' artist' : ''}`;
    el.dataset.i = String(i);
    if (it.kind === 'more') {
      el.innerHTML = '<span>더 보기</span>';
    } else if (it.image) {
      const img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.draggable = false;
      img.src = it.image; // display only: no CORS needed; the helper proxy is the second try
      img.onerror = () => {
        const alt = proxied(it.image);
        if (img.src !== new URL(alt, location.href).href && alt !== it.image) {
          img.src = alt;
          return;
        }
        img.remove();
        el.classList.add('noart');
      };
      el.appendChild(img);
    } else {
      el.classList.add('noart');
    }
    if (it.kind !== 'more') {
      el.style.setProperty('--hue', String(hashString(it.name || '') % 360));
      const cap = document.createElement('span');
      cap.className = 'sleeve-cap';
      cap.textContent = it.name || '';
      el.appendChild(cap);
    }
    if (it.current) el.classList.add('current');
    return el;
  }

  render() {
    if (!this.isOpen) return;
    const v = this.view;
    const searching = this.tab === 'search' && !this.sub;
    this.subBar.classList.toggle('hidden', !this.sub);
    this.searchBar.classList.toggle('hidden', !searching);
    this.panel.classList.toggle('searching', searching);
    if (searching) {
      const r = this.srch.results;
      this.root.querySelectorAll('[data-group]').forEach((b) => {
        const k = b.dataset.group;
        b.setAttribute('aria-selected', String(k === this.srch.group));
        b.querySelector('span').textContent = r ? String(r[k].length) : '';
        b.disabled = !r;
      });
    }
    if (this.sub) {
      this.subBar.querySelector('.crate-subtitle').textContent = this.sub.playlist.name;
    }
    const n = v ? this._count(v) : 0;
    let msg = '';
    if (v && v.error === 'not_own') msg = '다른 사용자의 플레이리스트는 트랙 목록을 볼 수 없어요. 통째로 재생은 할 수 있어요.';
    else if (searching && v && v.error) msg = v.error;
    else if (v && v.error) msg = `불러오지 못했어요 (${v.error})`;
    else if (searching && v && v.loading) msg = '찾는 중…';
    else if (v && v.loading && !n) msg = '불러오는 중…';
    else if (searching && !this.srch.results) msg = '듣고 싶은 곡이나 아티스트를 입력해 보세요';
    else if (searching && !n) msg = '결과가 없어요';
    else if (v && !n) msg = this.tab === 'queue' && !this.sub ? '대기열이 비어 있어요' : '비어 있어요';
    this.msg.textContent = msg;
    this.msg.classList.toggle('hidden', !msg);
    if (v && v.error && v.error !== 'not_own') {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = '다시 시도';
      retry.addEventListener('click', () => {
        if (this.sub) this.load('tracks', true, this.sub.playlist);
        else if (searching) this.runSearch(this.input.value.trim(), true);
        else this.load(this.tab, true);
      });
      this.msg.appendChild(retry);
    }
    if (!v) return;
    const f = v.focus;
    const lo = Math.max(0, f - WINDOW);
    const hi = Math.min(n - 1, f + WINDOW);
    for (const [i, el] of this.els) {
      if (i < lo || i > hi || el._item !== this._item(v, i)) {
        el.remove();
        this.els.delete(i);
      }
    }
    const sw = Math.round(Math.max(120, this.stage.clientHeight * 0.7));
    this.row.style.setProperty('--sw', `${sw}px`);
    for (let i = lo; i <= hi; i++) {
      const it = this._item(v, i);
      let el = this.els.get(i);
      if (!el) {
        el = this._sleeveEl(it, i);
        el._item = it;
        this.els.set(i, el);
        this.row.appendChild(el);
      }
      const o = i - f;
      const ao = Math.abs(o);
      let tf;
      if (o === 0) {
        tf = `translate3d(-50%, ${this.selected ? Math.round(-sw * 0.1) : 0}px, 0) scale(${this.selected ? 1.12 : 1.06})`;
      } else {
        const x = Math.sign(o) * (sw * 1.0 + (ao - 1) * sw * 0.88);
        tf = `translate3d(calc(-50% + ${x.toFixed(1)}px), 0, 0) scale(0.84)`;
      }
      el.style.transform = tf;
      el.style.zIndex = String(100 - ao);
      el.classList.toggle('focus', o === 0);
      el.classList.toggle('lifted', o === 0 && this.selected);
      el.style.opacity = ao > WINDOW - 1 ? '0' : '1';
    }
    this._detail(v);
  }

  _detail(v) {
    const it = this._item(v, v.focus);
    this.cdTitle.textContent = it ? it.name : '';
    const lines = [];
    if (it && it.current) lines.push('지금 재생 중');
    if (it && it.sub) lines.push(it.sub);
    if (it && it.kind === 'playlist') lines.push(it.own ? `${it.total}곡` : `${it.total}곡, 다른 사용자의 플레이리스트`);
    this.cdSub.textContent = lines.join('\n');
    let html = '';
    if (it && it.kind === 'more') html = '<button type="button" data-act="more">더 불러오기</button>';
    else if (it && this.selected) {
      if (it.kind === 'album' || it.kind === 'artist') {
        html = `<button type="button" class="primary" data-act="context">${it.kind === 'album' ? '앨범 재생' : '아티스트 재생'}</button>`;
      } else if (it.kind === 'playlist') {
        html = '<button type="button" class="primary" data-act="whole">통째로 재생</button>';
        if (it.own) html += '<button type="button" data-act="open">트랙 보기</button>';
        else html += '<small>다른 사용자의 플레이리스트는 통째로만 재생할 수 있어요</small>';
      } else {
        html = '<button type="button" class="primary" data-act="play">턴테이블에 올리기</button>';
        html += v.kind === 'search' ? '<button type="button" data-act="queue">대기열에 추가</button>' : '<small>레코드 위로 끌어다 놓아도 돼요</small>';
      }
    } else if (it) {
      html = '<small>한 번 더 누르거나 Enter를 누르면 꺼내요</small>';
    }
    this.cdActions.innerHTML = html;
  }

  // ---- navigation --------------------------------------------------------

  focusBy(d) {
    const v = this.view;
    if (!v) return;
    const n = this._count(v);
    const f = Math.max(0, Math.min(n - 1, v.focus + d));
    if (f === v.focus) return;
    v.focus = f;
    this.selected = false;
    this.render();
  }

  back() {
    if (this.selected) {
      this.selected = false;
      this.render();
    } else if (this.sub) {
      this.sub = null;
      this._clearRow();
      this.render();
    } else this.close();
  }

  /** Keyboard while open. Returns true if handled. */
  onKey(e) {
    if (!this.isOpen) return false;
    switch (e.key) {
      case 'ArrowLeft':
        this.focusBy(-1);
        return true;
      case 'ArrowRight':
        this.focusBy(1);
        return true;
      case 'ArrowUp':
      case 'Enter':
        this._select();
        return true;
      case 'ArrowDown':
        if (this.selected) {
          this.selected = false;
          this.render();
        }
        return true;
      case 'Escape':
        this.back();
        return true;
      case '1':
      case '2':
      case '3':
      case '4':
      case '5':
        this.setTab(TABS[Number(e.key) - 1][0]);
        return true;
      case '/':
        this.setTab('search');
        return true;
      default:
        return false;
    }
  }

  _select() {
    const v = this.view;
    if (!v) return;
    const it = this._item(v, v.focus);
    if (!it) return;
    if (it.kind === 'more') {
      this._act('more');
      return;
    }
    if (this.selected) {
      if (it.kind === 'playlist') this._act('whole');
      else if (it.kind === 'album' || it.kind === 'artist') this._act('context');
      else this._act('play');
      return;
    }
    this.selected = true;
    this.render();
  }

  _act(act) {
    const v = this.view;
    const i = v.focus;
    const it = this._item(v, i);
    if (!it) return;
    if (act === 'more') this.sub ? this.load('tracks', false) : this.load(this.tab, false);
    else if (act === 'whole') this._playPlaylist(it);
    else if (act === 'open') {
      this.selected = false;
      this.sub = null;
      this._clearRow();
      this.load('tracks', true, it);
    } else if (act === 'play' || act === 'context') this._playItem(v, i);
    else if (act === 'queue') this.player.addToQueue(it.uri);
  }

  _playPlaylist(pl) {
    this.close();
    this.app.loadFromCrate(() => this.player.playContext(pl.uri));
  }

  _playItem(v, i) {
    const it = v.items[i];
    if (!it) return;
    let fn;
    if (v.kind === 'tracks') fn = () => this.player.playContext(v.playlist.uri, it.uri);
    else if (v.kind === 'queue') fn = () => this.player.playUris(v.items.slice(i).map((x) => x.uri));
    else if (v.kind === 'liked') fn = () => this.player.playUris(v.items.slice(i, i + 50).map((x) => x.uri));
    else if (it.kind === 'album' || it.kind === 'artist') fn = () => this.player.playContext(it.uri);
    // A searched track plays inside its album, so music goes on afterwards (like the Spotify app).
    else if (v.kind === 'search' && it.track && it.track.albumUri) fn = () => this.player.playContext(it.track.albumUri, it.uri);
    else if (v.kind === 'playlists' || it.kind === 'playlist') {
      this._playPlaylist(it);
      return;
    } else fn = () => this.player.playUris([it.uri]);
    this.close();
    this.app.loadFromCrate(fn);
  }

  // ---- pointer: flip / drag onto the turntable --------------------------------

  _onWheel(e) {
    e.preventDefault();
    this._wheelAcc += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    const step = e.deltaMode === 1 ? 1 : 60;
    while (Math.abs(this._wheelAcc) >= step) {
      const d = Math.sign(this._wheelAcc);
      this._wheelAcc -= d * step;
      this.focusBy(d);
    }
  }

  _onDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const el = e.target.closest('.sleeve');
    const v = this.view;
    if (!v) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const stepPx = Math.max(40, this.stage.clientHeight * 0.2);
    let mode = null; // 'flip' | 'lift'
    let lastX = sx;
    let ghost = null;
    const i = el ? Number(el.dataset.i) : -1;
    const it = i >= 0 ? this._item(v, i) : null;
    this.stage.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!mode && Math.hypot(dx, dy) > 10) {
        mode = dy < -10 && -dy > Math.abs(dx) * 0.6 && it && it.kind !== 'more' ? 'lift' : 'flip';
        if (mode === 'lift') {
          if (v.focus !== i) {
            v.focus = i;
            this.render();
          }
          ghost = this._ghost(el, ev);
        }
      }
      if (mode === 'flip') {
        while (Math.abs(ev.clientX - lastX) >= stepPx) {
          const d = ev.clientX < lastX ? 1 : -1;
          lastX += d === 1 ? -stepPx : stepPx;
          this.focusBy(d);
        }
      } else if (mode === 'lift' && ghost) {
        ghost.style.transform = `translate(${ev.clientX}px, ${ev.clientY}px) translate(-50%, -50%) rotate(${dx * 0.02}deg)`;
        ghost.classList.toggle('over', this._overTurntable(ev.clientX, ev.clientY));
      }
    };
    const up = (ev) => {
      this.stage.removeEventListener('pointermove', move);
      this.stage.removeEventListener('pointerup', up);
      this.stage.removeEventListener('pointercancel', up);
      if (mode === 'lift' && ghost) {
        const ok = ev.type === 'pointerup' && this._overTurntable(ev.clientX, ev.clientY);
        ghost.remove();
        if (ok) this._playItemOrPlaylist(v, i);
        return;
      }
      if (!mode && ev.type === 'pointerup' && it) {
        if (it.kind === 'more') this._act('more');
        else if (v.focus !== i) {
          v.focus = i;
          this.selected = false;
          this.render();
        } else this._select();
      }
    };
    this.stage.addEventListener('pointermove', move);
    this.stage.addEventListener('pointerup', up);
    this.stage.addEventListener('pointercancel', up);
  }

  _playItemOrPlaylist(v, i) {
    const it = v.items[i];
    if (!it) return;
    if (it.kind === 'playlist') this._playPlaylist(it);
    else this._playItem(v, i);
  }

  _ghost(el, ev) {
    const g = document.createElement('div');
    g.className = 'sleeve-ghost';
    const img = el && el.querySelector('img');
    if (img) g.style.backgroundImage = `url("${img.src.replace(/"/g, '%22')}")`;
    else g.classList.add('noart');
    g.style.transform = `translate(${ev.clientX}px, ${ev.clientY}px) translate(-50%, -50%)`;
    document.body.appendChild(g);
    return g;
  }

  _overTurntable(x, y) {
    const L = this.app.getLayout();
    if (!L) return false;
    if (y > this.panel.getBoundingClientRect().top) return false; // still over the sheet
    return Math.hypot(x - L.spindle.x, y - L.spindle.y) < L.recordR * 1.02;
  }

  /** Is a point (client px) inside the crate panel? */
  contains(x, y) {
    if (!this.isOpen) return false;
    const r = this.panel.getBoundingClientRect();
    return y >= r.top && y <= r.bottom && x >= r.left && x <= r.right;
  }
}
