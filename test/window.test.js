import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClientList, parseWindowProps, cmdlineHasProfile, parsePgrp } from '../server/window.js';

test('parses the root client list', () => {
  assert.deepEqual(
    parseClientList('_NET_CLIENT_LIST(WINDOW): window id # 0x2400008, 0x2c00003, 0x360001d\n'),
    ['0x2400008', '0x2c00003', '0x360001d'],
  );
  assert.deepEqual(parseClientList('_NET_CLIENT_LIST(WINDOW): window id # 0x1e00004\n'), ['0x1e00004']);
  assert.deepEqual(parseClientList('_NET_CLIENT_LIST:  not found.\n'), []);
  assert.deepEqual(parseClientList(''), []);
  assert.deepEqual(parseClientList('_NET_CLIENT_LIST(WINDOW): window id # 0x12, ; rm -rf /, 0xzz, 0x123456789\n'), ['0x12']);
});

test('parses WM_CLASS, _NET_WM_PID and fullscreen state', () => {
  const fs = parseWindowProps(
    'WM_CLASS(STRING) = "127.0.0.1", "Google-chrome"\n' +
      '_NET_WM_PID(CARDINAL) = 3336\n' +
      '_NET_WM_STATE(ATOM) = _NET_WM_STATE_FOCUSED, _NET_WM_STATE_FULLSCREEN\n',
  );
  assert.deepEqual(fs, { instance: '127.0.0.1', class: 'Google-chrome', pid: 3336, fullscreen: true });

  const max = parseWindowProps(
    'WM_CLASS(STRING) = "google-chrome (/home/u/.local/share/lp-turntable/chrome-profile)", "Google-chrome"\n' +
      '_NET_WM_PID(CARDINAL) = 3336\n' +
      '_NET_WM_STATE(ATOM) = _NET_WM_STATE_MAXIMIZED_HORZ, _NET_WM_STATE_MAXIMIZED_VERT\n',
  );
  assert.equal(max.instance, 'google-chrome (/home/u/.local/share/lp-turntable/chrome-profile)');
  assert.equal(max.fullscreen, false);

  const empty = parseWindowProps('WM_CLASS(STRING) = "spotify", "Spotify"\n_NET_WM_PID(CARDINAL) = 11147\n_NET_WM_STATE(ATOM) = \n');
  assert.deepEqual(empty, { instance: 'spotify', class: 'Spotify', pid: 11147, fullscreen: false });

  const missing = parseWindowProps('WM_CLASS:  not found.\n_NET_WM_PID:  not found.\n_NET_WM_STATE:  not found.\n');
  assert.deepEqual(missing, { instance: null, class: null, pid: null, fullscreen: false });

  // a look-alike atom is not fullscreen
  assert.equal(parseWindowProps('_NET_WM_STATE(ATOM) = _NET_WM_STATE_FULLSCREEN_X\n').fullscreen, false);
});

test('matches the Chrome profile flag as a whole argument', () => {
  const p = '/home/u/.local/share/lp-turntable/chrome-profile';
  // Chrome rewrites argv into one space-joined string
  assert.equal(cmdlineHasProfile(`/opt/google/chrome/chrome --user-data-dir=${p} --app=http://127.0.0.1:8765/`, p), true);
  assert.equal(cmdlineHasProfile(`/opt/google/chrome/chrome\0--user-data-dir=${p}\0`, p), true);
  assert.equal(cmdlineHasProfile(`chrome --user-data-dir=${p}`, p), true);
  assert.equal(cmdlineHasProfile(`chrome --user-data-dir=${p}-old --app=x`, p), false);
  assert.equal(cmdlineHasProfile(`chrome --user-data-dir=/tmp${p}`, p), false);
  assert.equal(cmdlineHasProfile('chrome --app=http://127.0.0.1:8765/', p), false);
  assert.equal(cmdlineHasProfile('', p), false);
});

test('reads the process group from /proc/<pid>/stat', () => {
  assert.equal(parsePgrp('3336 (chrome) S 2214 2214 2214 0 -1 4194560 115821'), 2214);
  assert.equal(parsePgrp('42 (we ird) (name)) S 1 777 777 0'), 777);
  assert.equal(parsePgrp(''), null);
});

test('parses `systemctl --user show-environment`', async () => {
  const { parseSystemdEnv } = await import('../server/window.js');
  const env = parseSystemdEnv(
    'HOME=/home/u\nLANG=ko_KR.UTF-8\nDISPLAY=:0\nXAUTHORITY=/run/user/1000/gdm/Xauthority\n' +
      "WEIRD=$'a b\\'c'\nQUOTED=\"x y\"\nnot a line\n=bad\n",
  );
  assert.equal(env.DISPLAY, ':0');
  assert.equal(env.XAUTHORITY, '/run/user/1000/gdm/Xauthority');
  assert.equal(env.LANG, 'ko_KR.UTF-8');
  assert.equal(env.WEIRD, "a b'c");
  assert.equal(env.QUOTED, 'x y');
  assert.equal(Object.keys(env).length, 6);
  assert.deepEqual(parseSystemdEnv(''), {});
});

test('resolves DISPLAY / XAUTHORITY: process env, then user manager, then :0 + GDM Xauthority', async () => {
  const { resolveXEnv } = await import('../server/window.js');
  const gdm = '/run/user/1000/gdm/Xauthority';
  const yes = (f) => f === gdm;
  const no = () => false;
  assert.deepEqual(resolveXEnv({ DISPLAY: ':1', XAUTHORITY: '/x' }, { DISPLAY: ':0' }, 1000, yes), { DISPLAY: ':1', XAUTHORITY: '/x', source: 'process' });
  assert.deepEqual(resolveXEnv({}, { DISPLAY: ':0', XAUTHORITY: gdm }, 1000, no), { DISPLAY: ':0', XAUTHORITY: gdm, source: 'systemd' });
  assert.deepEqual(resolveXEnv({ DISPLAY: ':0' }, {}, 1000, yes), { DISPLAY: ':0', XAUTHORITY: gdm, source: 'process' });
  assert.deepEqual(resolveXEnv({}, {}, 1000, yes), { DISPLAY: ':0', XAUTHORITY: gdm, source: 'default' });
  assert.deepEqual(resolveXEnv({}, {}, 1000, no), { DISPLAY: ':0', source: 'default' });
});
