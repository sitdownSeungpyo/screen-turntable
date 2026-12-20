# LP Turntable — helper ↔ frontend contract

Helper: Node 24 HTTP server bound to `127.0.0.1`, port `8765` (env `PORT` overrides, for tests).

## HTTP
- `GET /` and any non-file path such as `/callback` → `public/index.html` (SPA; `Cache-Control: no-store`).
- `GET /<file>` → static file from `public/` (correct MIME; no directory traversal).
- `GET /img?u=<encoded https url>` → image proxy. Only `https:` hosts ending in `.scdn.co` or `.spotifycdn.com`
  (e.g. `i.scdn.co`, `mosaic.scdn.co`, `image-cdn-ak.spotifycdn.com`). Others → 400. Max 5 MB, 8 s timeout,
  in-memory LRU of 64 entries, passes `Content-Type`, `Cache-Control: max-age=86400`. Same-origin, so the frontend
  can read pixels from `<canvas>`.
- `GET /api/health` → `{"ok":true,"version":"0.0.1","capture":"running"|"idle"|"error","clients":N,"mpris":"connected"|"absent"}`
  (`version`: `package.json` version of the running helper, `"unknown"` if unreadable).
  (`mpris`: whether an MPRIS bridge is connected to the helper's socket, see below).
- `GET /api/window` → `{"ok":true,"windows":N,"fullscreen":bool}` — the kiosk app window(s) as the X11 window
  manager sees them: WM_CLASS instance `127.0.0.1` whose `_NET_WM_PID` (or that process's group leader) is a Chrome
  started with `--user-data-dir=<profile>` (default `~/.local/share/lp-turntable/chrome-profile`, env
  `LPV_CHROME_PROFILE` overrides, for tests). `fullscreen` = every such window has `_NET_WM_STATE_FULLSCREEN`.
  Read with `xprop`; no other windows are ever touched.
- `POST /api/window/fullscreen` with body `{"mode":"add"|"remove"|"toggle"}` → the same JSON as `GET /api/window`,
  re-read after the window manager acted (~300 ms, up to ~1.2 s). Sends an EWMH `_NET_WM_STATE` ClientMessage
  (`server/x11fs.py`, `python3` + `libX11.so.6`) so GNOME's top bar and dock are covered too. `toggle` sets all
  matched windows the same way (all fullscreen → remove, else add). Requirements, else the status in brackets:
  `Origin` exactly `http://127.0.0.1:<PORT>`, `http://localhost:<PORT>` or `http://[::1]:<PORT>` [403], in addition
  to the Host check [421]; `Content-Type: application/json` [415]; body ≤ 1 KB [413]; valid JSON and mode [400];
  other methods [405].
- X connection for both window endpoints: `DISPLAY` / `XAUTHORITY` from the helper's environment; if missing (the
  systemd --user service can start before GNOME imports them), from `systemctl --user show-environment` (cached once
  found); else `DISPLAY=:0` and `XAUTHORITY=/run/user/<uid>/gdm/Xauthority` if that file exists.
- Both window endpoints answer `{"ok":false,"error":"..."}` with status 503 when `xprop` fails (no reachable X
  display) or no app window is found (then also `"windows":0,"fullscreen":false`).
  The page uses them only in the launcher's `--app` window (`display-mode: standalone`); elsewhere, or when the
  helper answers `ok:false`, it falls back to the Fullscreen API.

- `/sp/v1/<path>?<query>` (GET, PUT, POST, DELETE) → Spotify Web API proxy to `https://api.spotify.com/v1/<path>?<query>`
  (fixed host; env `LPV_SPOTIFY_API` overrides the upstream base for tests only). Forwards the page's
  `Authorization: Bearer …` and JSON body; returns upstream status, body and `Content-Type`, plus `Retry-After` on
  429 (same-origin, so the page can read it). Rules, else the status in brackets: path segments only
  `[A-Za-z0-9_-]` (no `..`, `%`, empty segments) [400]; Host check [421]; `Origin` as for the fullscreen endpoint
  for non-GET, and if present on GET [403]; bearer token present [401]; body ≤ 64 KB [413], JSON if non-empty [415];
  other methods [405]; upstream timeout 10 s [504] or unreachable [502]. Tokens are never logged.
  Rate limit: any upstream 429 sets a global "blocked until" = now + `Retry-After` s (30 s if missing, max 24 h,
  never shortened). While blocked, every proxied call is answered locally with 429 + `Retry-After` (remaining s)
  without contacting Spotify.
- `GET /api/spotify-status` → `{"blockedUntil": epoch_ms | null}`. The page reads it before its first Spotify
  request, so a reload during a block sends nothing.

### Page request budget (public/js/lib/schedule.js)
`GET /me/player` every 10 s while playing (progress is interpolated locally) plus one poll ~1 s after the predicted
end of each track; 30 s paused or nothing playing; 60 s in night mode; none while the page is hidden. One coalesced
re-poll 600 ms after user commands; one poll when the helper's audio switches silent ↔ sound (held 1.5 s, at most
every 5 s). `GET /me/library/contains` once per track. Queue / playlists / library only while the record box is
open (cached 60 s); search one request per query (`type=track,album,artist,playlist&limit=10`, cached 5 min). The
search tab's landing (empty query, `public/js/home.js`) sends at most 4 requests when it is shown, one per row, each
cached 10 min: `GET /me/player/recently-played?limit=50`, `GET /me/top/tracks?time_range=short_term&limit=20` (scope
`user-top-read`; skipped when the stored token lacks it, a 403 scope answer is cached as the re-login card),
`GET /me/playlists?limit=20`, `GET /me/albums?limit=20`; nothing while blocked, a failed row is retried on the next
open. During
a 429 block nothing is sent (polls and commands); commands show "Spotify 요청 한도에 걸렸어요. 약 N분 뒤에 다시 돼요".
MPRIS (below, `public/js/lib/mpris.js`): a track or play/pause change reported by the desktop app is shown at once
and confirmed by one coalesced poll 700 ms later, at most one MPRIS-triggered poll per 3 s, none while blocked or
hidden. It replaces the track-end poll when the track changes naturally, so the budget does not grow. Ignored: the
first MPRIS event after connecting, repeats, `Paused` right after the app appears, anything while a user command is
in flight or inside its 1.6 s optimistic hold, episodes / ads / local files (`trackUri` null). A poll within 2.5 s
that still shows the state from before the change is taken as Web API lag: the MPRIS state stays and one more
confirming poll follows (≥ 3 s later). Demo mode ignores MPRIS unless `?demo=1&mpris=1`.
A track picked from search ("턴테이블에 올리기" or dropped on the record) plays in its album context
(`context_uri` = album, `offset.uri` = track) so playback continues after it; `uris:[track]` only without an album URI.

## MPRIS bridge (`server/mpris-bridge.py`, unit `lp-turntable-mpris.service`)
The Spotify desktop app (snap) answers MPRIS only to unconfined peers, so the snap-confined Node helper cannot read
it; a small `python3 -I` (stdlib + gi) process started by the systemd user manager does. Read-only: it watches
`PropertiesChanged` on `/org/mpris/MediaPlayer2` (`Metadata`, `PlaybackStatus`) and `NameOwnerChanged` for the bus
name (env `LPV_MPRIS_NAME`, default `org.mpris.MediaPlayer2.spotify`), reads both properties on start, and never
calls a method or sets a property. Position is not used (unreliable in Spotify's Linux client).
- Socket: the helper listens on `$XDG_RUNTIME_DIR/lp-turntable/mpris.sock` (env `LPV_MPRIS_SOCK` on both sides
  overrides; directory 0700, socket 0600). A stale socket file is replaced; one in use by another live process is
  left alone (retry every 5 s). The bridge connects (backoff 0.5 → 5 s), writes the current state first and then one
  line per change: newline-delimited JSON, ≤ 4096 bytes per line (longer lines drop the connection). It reconnects
  when the helper closes the socket.
- `mpris-bridge.py --once` prints the current event and exits (no socket); `--parse` turns
  `{"status":..,"metadata":{..}}` on stdin into an event (tests).

## WebSocket `ws://127.0.0.1:8765/ws`
Server → client JSON text messages only.

```json
{"type":"status","capture":"running"|"idle"|"error","message":"optional text"}
```

```json
{"type":"frame","t":1734100000000,"silent":false,
 "rms":0.31,"rmsL":0.30,"rmsR":0.33,
 "bass":0.72,"mid":0.40,"treble":0.18,
 "bands":[32 numbers, 0..1, log-spaced 30 Hz … 16 kHz, low→high],
 "beat":true,"beatStrength":0.8,"flux":0.12,"bpm":118}
```
- ~60 frames/s while audio is captured. `t` = `Date.now()` at the end of the analysed window.
- All level values are normalized 0..1 with adaptive gain (quiet tracks still move), already smoothed (fast attack, slower release).
- `beat` is true on exactly one frame per detected beat (low-band onset, refractory ≥ 250 ms); `beatStrength` 0..1.
- `bpm` = median-based estimate or `null`.
- `silent` true when the raw signal is near zero (paused / nothing playing); levels then decay to 0.
- Capture runs only while ≥ 1 client is connected (stops ~5 s after the last disconnects).

```json
{"type":"mpris","status":"Playing"|"Paused"|"Stopped"|"gone"|"absent",
 "trackUri":"spotify:track:<22 base62>"|null,"kind":"track"|"episode"|"ad"|"local"|"none"|"unknown",
 "title":"…","artists":["…"],"album":"…","artUrl":"https://i.scdn.co/image/…"|"","lengthMs":196333}
```
- The desktop app's state, sent to every client on each change (duplicates suppressed) and once right after
  connecting (after the `status` message). `gone` = the app is not running; `absent` = no bridge is connected.
- `trackUri` is set only for Spotify tracks (null for episodes, ads, local files; `kind` says which). Strings are
  capped (300 chars, ≤ 10 artists); `artUrl` only if the image proxy would accept it, else `""`; `lengthMs` 0 if unknown.
- The desktop app reports what it plays itself; whether it mirrors playback running on another device (phone as the
  speaker) depends on the client — the page treats MPRIS only as a hint and polls to confirm.

The audio reaches the Bluetooth speaker ~150–250 ms after the monitor sees it, so the frontend delays frames by a
configurable visual offset (default 180 ms).
