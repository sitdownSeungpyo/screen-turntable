#!/usr/bin/env python3
"""LP Turntable MPRIS bridge: Spotify desktop app (session D-Bus) -> helper (unix socket, NDJSON).

Read-only: watches org.mpris.MediaPlayer2.Player PropertiesChanged and NameOwnerChanged for one player
and reads Metadata / PlaybackStatus. It never calls Play/Pause/Next or sets a property.

Runs from the systemd --user unit lp-turntable-mpris.service, i.e. unconfined: the Spotify snap only talks
MPRIS to unconfined peers, so the snap-confined Node helper cannot do this itself.

Env:  LPV_MPRIS_NAME  bus name (default org.mpris.MediaPlayer2.spotify)
      LPV_MPRIS_SOCK  helper socket (default $XDG_RUNTIME_DIR/lp-turntable/mpris.sock)
Args: --once   print the current event as one JSON line and exit (no socket)
      --parse  read {"status": ..., "metadata": {...}} JSON on stdin, print the event (tests)
"""

import json
import os
import re
import socket
import sys

PLAYER_PATH = '/org/mpris/MediaPlayer2'
PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player'
MAX_LINE = 4096  # the helper drops longer lines; keep every event below it
TEXT_MAX = 300
ID_RE = re.compile(r'^[A-Za-z0-9]{22}$')
STATUSES = ('Playing', 'Paused', 'Stopped')


def default_sock_path():
    rt = os.environ.get('XDG_RUNTIME_DIR') or '/run/user/%d' % os.getuid()
    rt = re.sub(r'/snap\.[^/]+$', '', rt)  # a snap-run caller sees /run/user/<uid>/snap.<name>
    return os.path.join(rt, 'lp-turntable', 'mpris.sock')


def _text(v):
    return v[:TEXT_MAX] if isinstance(v, str) else ''


def parse_trackid(trackid, url):
    """-> (kind, id or None). kind: track | episode | ad | local | none | unknown."""
    tid = trackid if isinstance(trackid, str) else ''
    m = re.match(r'^(?:/com/spotify/|spotify:)(track|episode|ad|local)[/:](.*)$', tid)
    if not m and isinstance(url, str):
        m = re.match(r'^https://open\.spotify\.com/(track|episode|ad|local)/([^?#]*)', url)
    if not m:
        return ('none', None) if not tid else ('unknown', None)
    kind, rest = m.group(1), m.group(2)
    if kind == 'track' and ID_RE.match(rest):
        return 'track', rest
    return (kind if kind != 'track' else 'unknown'), None


def art_url(v):
    if not isinstance(v, str):
        return ''
    # Older clients sent https://open.spotify.com/image/<hash>; the image itself lives on i.scdn.co.
    m = re.match(r'^https?://open\.spotify\.com/image/([0-9a-f]+)$', v)
    if m:
        return 'https://i.scdn.co/image/' + m.group(1)
    return v if v.startswith('https://') and len(v) <= 2048 else ''


def event_from(status, md):
    """Plain values (PlaybackStatus string or None, Metadata dict or None) -> event dict."""
    if status is None:
        return {'status': 'gone', 'trackUri': None, 'kind': 'none', 'title': '', 'artists': [], 'album': '',
                'artUrl': '', 'lengthMs': 0}
    md = md if isinstance(md, dict) else {}
    kind, tid = parse_trackid(md.get('mpris:trackid'), md.get('xesam:url'))
    artists = md.get('xesam:artist')
    if isinstance(artists, str):
        artists = [artists]
    artists = [_text(a) for a in (artists if isinstance(artists, list) else []) if isinstance(a, str) and a][:10]
    try:
        length_ms = max(0, int(md.get('mpris:length') or 0) // 1000)  # microseconds -> ms
    except (TypeError, ValueError):
        length_ms = 0
    return {
        'status': status if status in STATUSES else 'Stopped',
        'trackUri': 'spotify:track:' + tid if tid else None,
        'kind': kind,
        'title': _text(md.get('xesam:title')),
        'artists': artists,
        'album': _text(md.get('xesam:album')),
        'artUrl': art_url(md.get('mpris:artUrl')),
        'lengthMs': min(length_ms, 24 * 3600 * 1000),
    }


def encode(ev):
    line = json.dumps(ev, ensure_ascii=False, separators=(',', ':'))
    if len(line.encode('utf-8')) >= MAX_LINE:
        ev = dict(ev, title=ev['title'][:80], album=ev['album'][:80], artists=ev['artists'][:3])
        line = json.dumps(ev, ensure_ascii=False, separators=(',', ':'))
    return (line + '\n').encode('utf-8')


# ---------------------------------------------------------------- D-Bus side (needs gi)

class Bridge:
    def __init__(self, name, sock_path):
        from gi.repository import Gio, GLib
        self.Gio, self.GLib = Gio, GLib
        self.name = name
        self.sock_path = sock_path
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self.last = None  # last event sent / to send (dict)
        self.sock = None
        self.watch = 0
        self.backoff = 0.5
        self.reconnect_src = 0
        self.refresh_src = 0

    # -- reading
    def _get(self, prop):
        GLib = self.GLib
        res = self.bus.call_sync(self.name, PLAYER_PATH, 'org.freedesktop.DBus.Properties', 'Get',
                                 GLib.Variant('(ss)', (PLAYER_IFACE, prop)), GLib.VariantType('(v)'),
                                 self.Gio.DBusCallFlags.NONE, 1500, None)
        return res.unpack()[0]

    def has_owner(self):
        GLib = self.GLib
        try:
            res = self.bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                                     'NameHasOwner', GLib.Variant('(s)', (self.name,)), GLib.VariantType('(b)'),
                                     self.Gio.DBusCallFlags.NONE, 1500, None)
            return bool(res.unpack()[0])
        except GLib.Error:
            return False

    def read(self):
        if not self.has_owner():
            return event_from(None, None)
        try:
            status = self._get('PlaybackStatus')
        except self.GLib.Error as e:
            log('read PlaybackStatus failed: %s' % e.message)
            return event_from(None, None)
        try:
            md = self._get('Metadata')
        except self.GLib.Error:
            md = {}
        return event_from(status if isinstance(status, str) else 'Stopped', md)

    # -- watching
    def subscribe(self):
        Gio = self.Gio
        self.bus.signal_subscribe(self.name, 'org.freedesktop.DBus.Properties', 'PropertiesChanged', PLAYER_PATH,
                                  PLAYER_IFACE, Gio.DBusSignalFlags.NONE, self._on_props)
        self.bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
                                  '/org/freedesktop/DBus', self.name, Gio.DBusSignalFlags.NONE, self._on_owner)

    def _on_props(self, _conn, _sender, _path, _iface, _signal, params):
        changed = params.unpack()[1]
        if 'Metadata' in changed or 'PlaybackStatus' in changed:
            self.schedule_refresh(60)  # Spotify sends several signals per track change: read once, settled

    def _on_owner(self, _conn, _sender, _path, _iface, _signal, params):
        _name, _old, new = params.unpack()
        if not new:
            self.emit(event_from(None, None))
        else:
            self.schedule_refresh(400)  # the app exports its properties shortly after taking the name
            self.GLib.timeout_add(2000, self._refresh_once)

    def schedule_refresh(self, ms):
        if not self.refresh_src:
            self.refresh_src = self.GLib.timeout_add(ms, self._refresh)

    def _refresh(self):
        self.refresh_src = 0
        self.emit(self.read())
        return False

    def _refresh_once(self):
        self.emit(self.read())
        return False

    # -- socket
    def emit(self, ev):
        if ev == self.last:
            return
        self.last = ev
        log('event %s %s %s' % (ev['status'], ev['trackUri'] or ev['kind'], ev['title']))
        self._send()

    def _send(self):
        if self.sock is None or self.last is None:
            return
        try:
            self.sock.sendall(encode(self.last))
        except OSError as e:
            log('send failed: %s' % e)
            self._drop()

    def connect(self):
        self.reconnect_src = 0
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(2.0)
        try:
            s.connect(self.sock_path)
        except OSError:
            s.close()
            self._retry()
            return False
        self.sock = s
        self.backoff = 0.5
        GLib = self.GLib
        self.watch = GLib.io_add_watch(s.fileno(), GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR,
                                       self._on_sock)
        log('connected to %s' % self.sock_path)
        self._send()  # the helper always gets the current state first
        return False

    def _on_sock(self, _fd, _cond):
        try:
            data = self.sock.recv(512)  # the helper sends nothing; readable means closed
        except OSError:
            data = b''
        if data:
            return True
        log('helper closed the socket')
        self.watch = 0
        self._drop()
        return False

    def _drop(self):
        if self.watch:
            self.GLib.source_remove(self.watch)
            self.watch = 0
        if self.sock is not None:
            try:
                self.sock.close()
            except OSError:
                pass
            self.sock = None
        self._retry()

    def _retry(self):
        if self.reconnect_src:
            return
        delay = self.backoff
        self.backoff = min(5.0, self.backoff * 2)
        self.reconnect_src = self.GLib.timeout_add(int(delay * 1000), self.connect)


def log(msg):
    print('[mpris] ' + msg, file=sys.stderr, flush=True)


def main(argv):
    name = os.environ.get('LPV_MPRIS_NAME') or 'org.mpris.MediaPlayer2.spotify'
    if '--parse' in argv:
        req = json.load(sys.stdin)
        sys.stdout.write(json.dumps(event_from(req.get('status'), req.get('metadata')), ensure_ascii=False) + '\n')
        return 0
    sock_path = os.environ.get('LPV_MPRIS_SOCK') or default_sock_path()
    try:
        bridge = Bridge(name, sock_path)
    except Exception as e:  # no session bus, no gi
        log('cannot start: %s' % e)
        return 1
    if '--once' in argv:
        sys.stdout.write(json.dumps(bridge.read(), ensure_ascii=False) + '\n')
        return 0
    import signal
    GLib = bridge.GLib
    loop = GLib.MainLoop()
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, lambda *_: (loop.quit(), False)[1])
    bridge.subscribe()
    bridge.emit(bridge.read())
    bridge.connect()
    log('watching %s, helper socket %s' % (name, sock_path))
    loop.run()
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
