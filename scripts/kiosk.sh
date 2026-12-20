#!/usr/bin/env bash
# LP 턴테이블 키오스크: 헬퍼가 뜰 때까지 기다린 뒤 Chrome을 앱 모드로 실행하고,
# 헬퍼를 통해 X11 창 관리자에 전체 화면을 요청한다(GNOME 상단 바·독까지 가림).
# Chrome의 --kiosk/--start-fullscreen은 여기서 실제로 전체 화면이 되지 않고 전환만 꼬이게 해서 쓰지 않는다.
# 전체 화면 켜기/끄기: F 키 또는 조작 막대의 버튼. 닫기: Ctrl+W 또는 Alt+F4.
# 설정: 환경 변수가 우선, 없으면 설치 마법사가 쓴 ~/.config/lp-turntable/env (PORT, LPV_CHROME_PROFILE, LPV_BROWSER).
set -u

CONF="${XDG_CONFIG_HOME:-${HOME}/.config}/lp-turntable/env"
if [[ -r "${CONF}" ]]; then
  while IFS='=' read -r key val; do
    case "${key}" in
      PORT | LPV_CHROME_PROFILE | LPV_BROWSER) [[ -n "${!key:-}" ]] || printf -v "${key}" '%s' "${val}" ;;
    esac
  done <"${CONF}"
fi

PORT="${PORT:-8765}"
URL="http://127.0.0.1:${PORT}/"
ORIGIN="http://127.0.0.1:${PORT}"
PROFILE="${LPV_CHROME_PROFILE:-${HOME}/.local/share/lp-turntable/chrome-profile}"

CHROME="${LPV_BROWSER:-}"
if [[ -z "${CHROME}" ]]; then
  for b in google-chrome google-chrome-stable chromium chromium-browser; do
    if command -v "${b}" >/dev/null 2>&1; then CHROME="$(command -v "${b}")"; break; fi
  done
fi
if [[ -z "${CHROME}" ]]; then
  echo "Chrome이나 Chromium을 찾지 못했습니다 (google-chrome, chromium). LPV_BROWSER로 경로를 지정할 수 있습니다." >&2
  exit 1
fi

# Ask the helper to make the app window(s) fullscreen; true once it reports fullscreen:true.
fullscreen() {
  curl -fsS -m 5 -H "Origin: ${ORIGIN}" -H 'Content-Type: application/json' \
    -d '{"mode":"add"}' "${URL}api/window/fullscreen" 2>/dev/null | grep -q '"fullscreen":true'
}

# A turntable page is already open (it holds the helper's WebSocket) -> don't add a second window,
# just make it fullscreen. If Chrome only lingers in the background after its window was closed,
# launching again hands the URL to that instance, which opens a new window.
if pgrep -u "$(id -u)" -f -- "--user-data-dir=${PROFILE}( |$)" >/dev/null 2>&1 \
   && curl -fsS -m 1 "${URL}api/health" 2>/dev/null | grep -q '"clients":[1-9]'; then
  echo "LP 턴테이블 화면이 이미 열려 있습니다. 전체 화면으로 전환합니다." >&2
  fullscreen || echo "경고: 전체 화면으로 전환하지 못했습니다." >&2
  exit 0
fi

for _ in $(seq 1 60); do
  curl -fsS -m 1 "${URL}api/health" >/dev/null 2>&1 && break
  sleep 0.5
done
curl -fsS -m 1 "${URL}api/health" >/dev/null 2>&1 \
  || echo "경고: 헬퍼(${URL})가 30초 안에 응답하지 않았습니다. 그래도 실행합니다." >&2

mkdir -p "${PROFILE}"
"${CHROME}" \
  --user-data-dir="${PROFILE}" \
  --app="${URL}" \
  --no-first-run \
  --no-default-browser-check \
  --noerrdialogs \
  --disable-session-crashed-bubble \
  --disable-features=Translate \
  --password-store=basic \
  --ozone-platform-hint=auto \
  --enable-gpu-rasterization \
  --ignore-gpu-blocklist \
  --autoplay-policy=no-user-gesture-required &
CHROME_PID=$!
trap 'kill "${CHROME_PID}" 2>/dev/null; exit 143' TERM INT HUP

# Wait up to 15 s for the app window to appear, then make it fullscreen.
ok=0
for _ in $(seq 1 30); do
  sleep 0.5
  if fullscreen; then ok=1; break; fi
done
[ "${ok}" = 1 ] || echo "경고: 15초 안에 전체 화면으로 전환하지 못했습니다 (F 키로 다시 시도)." >&2

wait "${CHROME_PID}"
