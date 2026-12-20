#!/usr/bin/env bash
# LP 턴테이블 설치 마법사 (사용자 단위, sudo 불필요). 다시 실행하면 제자리 업그레이드 후 서비스를 재시작한다.
# 사용법: scripts/install.sh --help
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/tui.sh
. "${SRC}/scripts/lib/tui.sh"

VERSION="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "${SRC}/package.json" 2>/dev/null | head -n 1)"
VERSION="${VERSION:-?}"
CONFIG_HOME="${XDG_CONFIG_HOME:-${HOME}/.config}"
DATA_HOME="${XDG_DATA_HOME:-${HOME}/.local/share}"
CONF_DIR="${CONFIG_HOME}/lp-turntable"
CONF="${CONF_DIR}/env"
UNIT_DIR="${CONFIG_HOME}/systemd/user"
UNIT="${UNIT_DIR}/lp-turntable.service"
MPRIS_UNIT="${UNIT_DIR}/lp-turntable-mpris.service"
AUTOSTART="${CONFIG_HOME}/autostart/lp-turntable-kiosk.desktop"
APP="${DATA_HOME}/applications/lp-turntable.desktop"
LOG_DIR="${XDG_CACHE_HOME:-${HOME}/.cache}/lp-turntable"
PYTHON="/usr/bin/python3"
DEFAULT_PORT=8765
# Installed items (everything else under the install dir, e.g. chrome-profile, is user data and never touched).
ITEMS=(server public docs scripts node_modules package.json package-lock.json CHANGELOG.md)

# ------------------------------------------------------------------ options

YES=0 DRY=0 NO_SYSTEMD=0 OPT_AUTOSTART="" OPT_START="" OPT_PORT="" OPT_PREFIX=""

usage() {
  cat <<EOF
LP 턴테이블 ${VERSION} 설치 마법사

사용법: install.sh [옵션]

  -y, --yes          묻지 않고 기본값으로 설치 (자동 실행 켬, 바로 실행, 포트 ${DEFAULT_PORT})
      --no-autostart 로그인할 때 자동 실행하지 않음
      --no-start     설치 후 바로 실행하지 않음
      --port N       도우미 포트 (기본 ${DEFAULT_PORT}). 바꾸면 Spotify Redirect URI도 바꿔야 해요
      --prefix DIR   설치 폴더 (기본 ~/.local/share/lp-turntable)
      --no-systemd   파일 복사와 npm 설치만 (서비스·바탕화면 항목·설정 파일 없음, 시험용)
      --dry-run      바꾸지 않고 할 일만 보여 줌
  -h, --help         이 도움말

다시 실행하면 업그레이드예요. Chrome 프로필(로그인 정보)과 설정은 그대로 둬요.
환경 변수: NO_COLOR=1 이면 색 없이 출력해요.
EOF
}

die_usage() { printf '%s\n' "$1" >&2; printf "'install.sh --help'로 사용법을 확인하세요.\n" >&2; exit 2; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    -y | --yes) YES=1 ;;
    --no-autostart) OPT_AUTOSTART=0 ;;
    --no-start) OPT_START=0 ;;
    --port) [[ $# -ge 2 ]] || die_usage "--port 뒤에 숫자가 필요해요."; OPT_PORT="$2"; shift ;;
    --port=*) OPT_PORT="${1#*=}" ;;
    --prefix) [[ $# -ge 2 ]] || die_usage "--prefix 뒤에 폴더가 필요해요."; OPT_PREFIX="$2"; shift ;;
    --prefix=*) OPT_PREFIX="${1#*=}" ;;
    --no-systemd) NO_SYSTEMD=1 ;;
    --dry-run) DRY=1 ;;
    -h | --help) usage; exit 0 ;;
    *) die_usage "알 수 없는 옵션: $1" ;;
  esac
  shift
done

valid_port() { [[ "$1" =~ ^[0-9]{2,5}$ ]] && (("$1" >= 1024 && "$1" <= 65535)); }
[[ -z "${OPT_PORT}" ]] || valid_port "${OPT_PORT}" || die_usage "포트는 1024~65535 사이 숫자여야 해요: ${OPT_PORT}"

# Previous install settings (upgrade): KEY=VALUE lines written by this script.
conf_get() { [[ -f "${CONF}" ]] && sed -n "s/^$1=//p" "${CONF}" | tail -n 1; return 0; }
PREV_PORT="$(conf_get PORT)"
PREV_PREFIX="$(conf_get LPV_PREFIX)"

DEST="${OPT_PREFIX:-${PREV_PREFIX:-${DATA_HOME}/lp-turntable}}"
[[ "${DEST}" == /* ]] || DEST="${PWD}/${DEST}"
DEST="${DEST%/}"
[[ "${DEST}" =~ ^/[A-Za-z0-9._/@+-]+$ ]] || die_usage "설치 폴더 경로에는 영문, 숫자, . _ - + @ / 만 쓸 수 있어요: ${DEST}"
case "${DEST}" in "${HOME}" | /usr | /usr/* | /etc | /etc/* | /bin | /sbin | /lib*) die_usage "이 폴더에는 설치할 수 없어요: ${DEST}" ;; esac
STAGE="${DEST}/.staging"
PORT="${OPT_PORT:-${PREV_PORT:-${DEFAULT_PORT}}}"
valid_port "${PORT}" || PORT="${DEFAULT_PORT}"

tui_init "${YES}"
disp() { local p="$1"; [[ "${p}" == "${HOME}"* ]] && p="~${p#"${HOME}"}"; printf '%s' "${p}"; }

if [[ "${EUID}" -eq 0 ]]; then
  tui_fail "root로 실행하지 마세요. 일반 사용자로 실행하세요 (sudo 없이)."
  exit 1
fi

# ------------------------------------------------------------------ interrupt handling

CRITICAL=0 PENDING_INT=0 STAGED=0
cleanup_stage() { [[ "${DRY}" -eq 1 || "${STAGED}" -eq 0 ]] || rm -rf "${STAGE:?}" "${DEST:?}/.old"; }
on_int() {
  # No `return` in here: bash then hands the interrupted command's status (130) back and errexit ends the script.
  if [[ "${CRITICAL}" -eq 1 ]]; then
    PENDING_INT=1
  else
    on_int_now
  fi
}
on_int_now() {
  tui_kill_step
  printf '\r\e[K' >&2
  cleanup_stage
  tui_cursor_show
  printf '\n'
  tui_warn "중단했어요. 기존 설치는 바뀌지 않았어요."
  exit 130
}
trap on_int INT TERM HUP
trap 'tui_cursor_show' EXIT

# ------------------------------------------------------------------ helpers

FAILS=0
node_major() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true; }
NODE="" NODE_VER="" NPM="" NODE_OLD=""
find_node() {
  local c m
  for c in "$(command -v node 2>/dev/null || true)" /snap/bin/node /usr/local/bin/node /usr/bin/node; do
    [[ -n "${c}" && -x "${c}" ]] || continue
    m="$(node_major "${c}")"
    if [[ "${m}" =~ ^[0-9]+$ ]] && ((m >= 20)); then
      NODE="${c}"
      NODE_VER="$("${c}" -v 2>/dev/null || true)"
      return 0
    fi
    [[ -n "${m}" ]] && NODE_OLD="${c} (v${m})"
  done
  return 1
}
find_npm() {
  if [[ -x "$(dirname "${NODE}")/npm" ]]; then NPM="$(dirname "${NODE}")/npm"; else NPM="$(command -v npm 2>/dev/null || true)"; fi
  [[ -n "${NPM}" ]]
}
BROWSER="" BROWSER_NAME=""
find_browser() {
  local b
  for b in google-chrome google-chrome-stable chromium chromium-browser; do
    if command -v "${b}" >/dev/null 2>&1; then
      BROWSER="$(command -v "${b}")"
      case "${b}" in google-chrome*) BROWSER_NAME="Google Chrome" ;; *) BROWSER_NAME="Chromium" ;; esac
      return 0
    fi
  done
  return 1
}
has_gi() { [[ -x "${PYTHON}" ]] && "${PYTHON}" -I -c 'import gi; gi.require_version("Gio", "2.0"); from gi.repository import Gio' 2>/dev/null; }

# offer_fix <default Y|N> <command> : show the command; when interactive, ask and run it in this terminal.
offer_fix() {
  local def="$1" cmd="$2"
  tui_cmd "${cmd}"
  [[ "${DRY}" -eq 0 && "${TUI_INTERACTIVE}" -eq 1 ]] || return 1
  tui_confirm "지금 실행할까요? (sudo 비밀번호를 물을 수 있어요)" "${def}" "실행" "나중에" || return 1
  printf '\n'
  if bash -c "${cmd}"; then printf '\n'; return 0; fi
  printf '\n'
  tui_fail "명령이 실패했어요: ${cmd}"
  return 1
}

health() { curl -fsS -m 1 "http://127.0.0.1:$1/api/health" 2>/dev/null; }
port_state() { # free | ours | other
  local h
  h="$(health "$1" || true)"
  if [[ "${h}" == *'"capture"'* ]]; then echo ours; return; fi
  if timeout 1 bash -c ": </dev/tcp/127.0.0.1/$1" 2>/dev/null; then echo other; else echo free; fi
}
has_display() { [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; }

# step <label> <dry-run detail> <command...>
step() {
  local label="$1" detail="$2" line
  shift 2
  if [[ "${DRY}" -eq 1 ]]; then
    tui_skip "${label}"
    while IFS= read -r line; do [[ -n "${line}" ]] && tui_hint "${line}"; done <<<"${detail}"
    TUI_RC=0
    return 0
  fi
  tui_step "${label}" "$@"
}

# ------------------------------------------------------------------ banner

tui_banner "LP 턴테이블  v${VERSION}" "설치 마법사" "Spotify를 LP처럼 돌려 듣는 화면"
printf '\n'
[[ "${DRY}" -eq 1 ]] && tui_warn "${C_B}dry-run${C_RST}: 아무것도 바꾸지 않고 할 일만 보여 드려요."
if [[ "${YES}" -eq 0 && "${TUI_INTERACTIVE}" -eq 0 ]]; then
  tui_hint "입력할 수 있는 터미널이 아니어서 기본값으로 진행해요 (--yes 와 같음)."
fi

LOG=/dev/null LOG_SHOWN="(dry-run: 기록 안 함)"
if [[ "${DRY}" -eq 0 ]]; then
  mkdir -p "${LOG_DIR}"
  LOG="${LOG_DIR}/install-$(date '+%Y%m%d-%H%M%S').log"
  LOG_SHOWN="$(disp "${LOG}")"
  {
    echo "LP 턴테이블 ${VERSION} 설치 기록 $(date '+%F %T')"
    echo "src=${SRC} dest=${DEST} port=${PORT} yes=${YES} no_systemd=${NO_SYSTEMD}"
  } >"${LOG}"
fi
TUI_LOG="${LOG}"

# ------------------------------------------------------------------ 1. preflight

tui_section "1. 설치 전 점검"

if [[ "$(uname -s)" == "Linux" ]]; then
  OS_NAME="Linux"
  # shellcheck disable=SC1091
  [[ -r /etc/os-release ]] && OS_NAME="$(. /etc/os-release && printf '%s' "${PRETTY_NAME:-Linux}")"
  tui_ok "운영체제 · ${OS_NAME}"
else
  tui_fail "Linux에서만 설치할 수 있어요 ($(uname -s))."
  exit 1
fi

if find_node; then
  tui_ok "Node ${NODE_VER} · $(disp "${NODE}")"
else
  if [[ -n "${NODE_OLD}" ]]; then tui_fail "Node 20 이상이 필요해요. 찾은 버전: ${NODE_OLD}"; else tui_fail "Node가 없어요 (20 이상 필요)."; fi
  if command -v snap >/dev/null 2>&1; then
    if offer_fix Y "sudo snap install node --classic" && find_node; then
      tui_ok "Node ${NODE_VER} · $(disp "${NODE}")"
    else
      FAILS=$((FAILS + 1))
    fi
  else
    tui_hint "https://nodejs.org 에서 Node 20 이상을 설치한 뒤 다시 실행하세요."
    FAILS=$((FAILS + 1))
  fi
fi

if [[ -n "${NODE}" ]]; then
  if find_npm; then
    NPM_VER="$("${NPM}" --version 2>/dev/null || echo '?')"
    tui_ok "npm ${NPM_VER} · $(disp "${NPM}")"
  else
    tui_fail "npm이 없어요."
    tui_hint "Node와 함께 설치되는 npm이 필요해요 (snap node에는 들어 있어요)."
    FAILS=$((FAILS + 1))
  fi
fi

if command -v pw-record >/dev/null 2>&1; then
  tui_ok "PipeWire · pw-record"
else
  tui_fail "pw-record가 없어요. 음악에 맞춰 반응하는 효과에 필요해요."
  if offer_fix Y "sudo apt install -y pipewire-bin" && command -v pw-record >/dev/null 2>&1; then
    tui_ok "PipeWire · pw-record"
  else
    FAILS=$((FAILS + 1))
  fi
fi

if command -v curl >/dev/null 2>&1; then
  tui_ok "curl"
else
  tui_fail "curl이 없어요. 키오스크 실행 스크립트에 필요해요."
  if offer_fix Y "sudo apt install -y curl" && command -v curl >/dev/null 2>&1; then tui_ok "curl"; else FAILS=$((FAILS + 1)); fi
fi

if find_browser; then
  tui_ok "브라우저 · ${BROWSER_NAME} ($(disp "${BROWSER}"))"
else
  tui_warn "Chrome이나 Chromium이 없어요. 키오스크 화면을 띄울 수 없어요."
  tui_hint "Chrome: https://www.google.com/chrome/  또는"
  if offer_fix N "sudo snap install chromium" && find_browser; then tui_ok "브라우저 · ${BROWSER_NAME}"; fi
fi

MPRIS_OK=0
if has_gi; then
  MPRIS_OK=1
  tui_ok "MPRIS 브리지 · python3 + gi"
else
  tui_warn "python3-gi가 없어요 (선택). 다른 기기에서 바꾼 곡이 몇 초 늦게 반영돼요."
  if offer_fix N "sudo apt install -y python3-gi" && has_gi; then MPRIS_OK=1 && tui_ok "MPRIS 브리지 · python3 + gi"; fi
fi

case "${XDG_SESSION_TYPE:-}" in
  x11)
    if command -v xprop >/dev/null 2>&1; then
      tui_ok "화면 세션 · X11 (전체 화면 도우미 사용 가능)"
    else
      tui_warn "xprop이 없어요. 상단 바까지 덮는 전체 화면이 안 돼요."
      offer_fix N "sudo apt install -y x11-utils" || true
    fi
    ;;
  wayland)
    tui_warn "화면 세션 · Wayland. 전체 화면 도우미는 X11 전용이에요."
    tui_hint "로그인 화면 톱니바퀴에서 'Ubuntu on Xorg'를 고르거나, 앱에서 F11을 쓰세요."
    ;;
  *)
    tui_warn "그래픽 세션이 아니에요 (SSH 등). 화면은 다음 로그인 때 떠요."
    ;;
esac

if [[ "${NO_SYSTEMD}" -eq 1 ]]; then
  tui_skip "systemd 사용자 서비스 · 건너뜀 (--no-systemd)"
elif systemctl --user show-environment >/dev/null 2>&1; then
  tui_ok "systemd 사용자 서비스"
else
  tui_fail "systemd 사용자 서비스(systemctl --user)를 쓸 수 없어요."
  tui_hint "데스크톱에 로그인한 터미널에서 실행하세요. 파일만 설치하려면 --no-systemd"
  FAILS=$((FAILS + 1))
fi

if [[ "${FAILS}" -gt 0 ]]; then
  printf '\n'
  if [[ "${DRY}" -eq 1 ]]; then
    tui_warn "필요한 항목 ${FAILS}개가 없어요. 실제 설치는 여기서 멈춰요 (dry-run이라 계속 보여 드려요)."
  else
    tui_fail "필요한 항목 ${FAILS}개가 없어요. 위 명령으로 설치한 뒤 다시 실행하세요."
    exit 1
  fi
fi

# ------------------------------------------------------------------ 2. choices

tui_section "2. 설정"

OLD_VERSION=""
if [[ -f "${DEST}/package.json" ]]; then
  OLD_VERSION="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "${DEST}/package.json" | head -n 1)"
  OLD_VERSION="${OLD_VERSION:-?}"
  tui_ok "기존 설치 발견 · v${OLD_VERSION} ${G_ARROW} v${VERSION} 업그레이드 (Chrome 프로필·설정 유지)"
fi
tui_ok "설치 폴더 · $(disp "${DEST}")"

AUTOSTART_ON=0 START_ON=0
if [[ "${NO_SYSTEMD}" -eq 1 ]]; then
  tui_skip "로그인할 때 자동 실행 · 건너뜀 (--no-systemd)"
elif [[ "${OPT_AUTOSTART}" == 0 ]]; then
  tui_skip "로그인할 때 자동 실행 · 아니오 (--no-autostart)"
elif tui_confirm "로그인할 때 자동으로 켤까요?" Y "예" "아니오"; then
  AUTOSTART_ON=1
fi

if [[ "${NO_SYSTEMD}" -eq 1 ]]; then
  tui_skip "설치 후 바로 실행 · 건너뜀 (--no-systemd)"
elif [[ "${OPT_START}" == 0 ]]; then
  tui_skip "설치 후 바로 실행 · 아니오 (--no-start)"
elif [[ -z "${BROWSER}" ]]; then
  tui_skip "설치 후 바로 실행 · 건너뜀 (브라우저 없음)"
elif ! has_display; then
  tui_skip "설치 후 바로 실행 · 건너뜀 (화면 세션 없음)"
elif tui_confirm "설치가 끝나면 바로 실행할까요?" Y "예" "아니오"; then
  START_ON=1
fi

while :; do
  if [[ -z "${OPT_PORT}" && "${TUI_INTERACTIVE}" -eq 1 ]]; then
    ans="$(tui_input "도우미 포트" "${PORT}")"
    if ! valid_port "${ans}"; then
      tui_warn "1024~65535 사이 숫자를 넣어 주세요."
      continue
    fi
    PORT="${ans}"
  fi
  PSTATE="$(port_state "${PORT}")"
  case "${PSTATE}" in
    free) tui_ok "포트 ${PORT} · 비어 있음" ;;
    ours)
      if [[ "${NO_SYSTEMD}" -eq 1 ]]; then
        tui_warn "포트 ${PORT} · 이미 실행 중인 LP 턴테이블이 써요. 직접 실행할 때는 다른 PORT를 쓰세요."
      else
        tui_ok "포트 ${PORT} · 지금 실행 중인 LP 턴테이블 (업그레이드하며 다시 시작해요)"
      fi
      ;;
    other)
      if [[ "${NO_SYSTEMD}" -eq 1 || "${DRY}" -eq 1 ]]; then
        tui_warn "포트 ${PORT} · 다른 프로그램이 쓰고 있어요."
      else
        tui_fail "포트 ${PORT} · 다른 프로그램이 쓰고 있어요."
        if [[ -z "${OPT_PORT}" && "${TUI_INTERACTIVE}" -eq 1 ]]; then
          PORT=$((PORT + 1))
          continue
        fi
        tui_hint "--port 로 다른 포트를 고르세요."
        exit 1
      fi
      ;;
  esac
  break
done
REDIRECT="http://127.0.0.1:${PORT}/callback"
if [[ "${PORT}" != "${DEFAULT_PORT}" ]]; then
  tui_warn "기본 포트가 아니에요. Spotify 앱의 Redirect URI를 ${C_B}${REDIRECT}${C_RST} 로 등록하세요."
fi
if [[ -n "${PREV_PORT}" && "${PREV_PORT}" != "${PORT}" ]]; then
  tui_warn "포트가 ${PREV_PORT} ${G_ARROW} ${PORT}로 바뀌어요. 앱에서 Client ID를 다시 입력하고 로그인해야 해요."
fi

# Chrome profile: under the install dir, except snap Chromium, which cannot write hidden dirs in $HOME.
PROFILE="${DEST}/chrome-profile"
if [[ "${BROWSER_NAME}" == "Chromium" && -x /snap/bin/chromium ]]; then
  PROFILE="${HOME}/snap/chromium/common/lp-turntable-profile"
fi

if [[ "${DRY}" -eq 0 && "${TUI_INTERACTIVE}" -eq 1 ]]; then
  printf '\n'
  tui_confirm "설치를 시작할까요?" Y "시작" "취소" || { tui_hint "취소했어요. 바뀐 것은 없어요."; exit 0; }
fi

# ------------------------------------------------------------------ 3. install

s_stage() {
  rm -rf "${STAGE:?}" "${DEST:?}/.old"
  mkdir -p "${STAGE}"
  local d f
  for d in server public docs scripts; do
    [[ -d "${SRC}/${d}" ]] || continue
    if command -v rsync >/dev/null 2>&1; then
      rsync -a --exclude '__pycache__' --exclude '*.pyc' "${SRC}/${d}/" "${STAGE}/${d}/"
    else
      cp -a "${SRC}/${d}" "${STAGE}/${d}"
    fi
  done
  for f in package.json package-lock.json CHANGELOG.md; do
    [[ -f "${SRC}/${f}" ]] && cp -f "${SRC}/${f}" "${STAGE}/"
  done
  chmod +x "${STAGE}/scripts/"*.sh
  echo "copied ${SRC} -> ${STAGE}"
}

s_npm() {
  cd "${STAGE}"
  PATH="$(dirname "${NODE}"):${PATH}" "${NPM}" ci --omit=dev --no-audit --no-fund
}

s_stop() {
  local u stopped=0
  for u in lp-turntable-mpris.service lp-turntable.service; do
    if systemctl --user is-active --quiet "${u}"; then
      systemctl --user stop "${u}"
      stopped=1
    fi
  done
  [[ "${stopped}" -eq 1 ]] || echo "no running service"
}

s_swap() {
  local item
  mkdir -p "${DEST}/.old"
  for item in "${ITEMS[@]}"; do
    [[ -e "${STAGE}/${item}" ]] || continue
    [[ -e "${DEST}/${item}" ]] && mv "${DEST}/${item}" "${DEST}/.old/"
    mv "${STAGE}/${item}" "${DEST}/${item}"
  done
  rm -rf "${DEST:?}/.old" "${STAGE:?}"
  echo "installed into ${DEST}"
}

conf_text() {
  cat <<EOF
# LP 턴테이블 설정 (설치 마법사가 작성). 바꾼 뒤: systemctl --user restart lp-turntable
# systemd 서비스와 scripts/kiosk.sh가 읽어요. 형식: 한 줄에 KEY=VALUE, 따옴표 없이.
PORT=${PORT}
LPV_PREFIX=${DEST}
LPV_CHROME_PROFILE=${PROFILE}
EOF
}

write_file() { # write_file <path> : stdin -> path, atomically
  mkdir -p "$(dirname "$1")"
  cat >"$1.tmp.$$"
  mv -f "$1.tmp.$$" "$1"
}

s_conf() { conf_text | write_file "${CONF}"; cat "${CONF}"; }

unit_text() {
  # default.target: the user manager reaches it on every login (GNOME 46 included) without depending on
  # graphical-session.target ordering. The helper needs no display; it only touches PipeWire (socket-activated,
  # same user session) when a WebSocket client connects, so After=pipewire.service is enough.
  cat <<EOF
[Unit]
Description=LP Turntable visualizer helper (static server + PipeWire analysis)
After=pipewire.service wireplumber.service

[Service]
Type=simple
ExecStart=${NODE} ${DEST}/server/index.js
WorkingDirectory=${DEST}
Environment=PORT=${PORT}
EnvironmentFile=-${CONF}
Environment=NODE_ENV=production
Environment=LPV_MPRIS_SOCK=%t/lp-turntable/mpris.sock
Restart=on-failure
RestartSec=3
KillMode=control-group
TimeoutStopSec=5

[Install]
WantedBy=default.target
EOF
}

# MPRIS bridge: Spotify desktop app -> helper, so changes made on another device show within ~1 s at no Web API
# cost. Must run unconfined (system python3 started by the user manager): the Spotify snap only talks MPRIS to
# unconfined peers, which the snap-confined Node helper is not. Optional: without it the page just polls.
mpris_unit_text() {
  cat <<EOF
[Unit]
Description=LP Turntable MPRIS bridge (Spotify desktop app -> helper, read-only)
PartOf=lp-turntable.service
After=lp-turntable.service

[Service]
Type=simple
ExecStart=${PYTHON} -I ${DEST}/server/mpris-bridge.py
Environment=LPV_MPRIS_SOCK=%t/lp-turntable/mpris.sock
Restart=on-failure
RestartSec=3
TimeoutStopSec=5

[Install]
WantedBy=lp-turntable.service
EOF
}

s_units() {
  unit_text | write_file "${UNIT}"
  if [[ "${MPRIS_OK}" -eq 1 ]]; then
    mpris_unit_text | write_file "${MPRIS_UNIT}"
  else
    systemctl --user disable lp-turntable-mpris.service 2>/dev/null || true
    rm -f "${MPRIS_UNIT}"
  fi
  systemctl --user daemon-reload
  systemctl --user enable lp-turntable.service
  [[ "${MPRIS_OK}" -eq 1 ]] && systemctl --user enable lp-turntable-mpris.service
  [[ "${MPRIS_OK}" -eq 1 ]] || tui_step_warn "MPRIS 브리지 없이 설치했어요 (python3-gi 없음)."
}

s_start() {
  systemctl --user restart lp-turntable.service
  if [[ "${MPRIS_OK}" -eq 1 ]]; then systemctl --user restart lp-turntable-mpris.service; fi
}

s_health() {
  local h="" i
  for i in $(seq 1 40); do
    h="$(health "${PORT}" || true)"
    [[ -n "${h}" ]] && break
    sleep 0.25
  done
  echo "health: ${h:-none} (after ${i} tries)"
  [[ -n "${h}" ]] || { echo "no answer from http://127.0.0.1:${PORT}/api/health"; systemctl --user status --no-pager lp-turntable.service || true; exit 1; }
  [[ "${h}" == *"\"version\":\"${VERSION}\""* ]] || tui_step_warn "응답은 왔지만 버전이 달라요: ${h}"
}

desktop_entry() { # desktop_entry autostart|app
  if [[ "$1" == autostart ]]; then
    cat <<EOF
[Desktop Entry]
Type=Application
Name=LP 턴테이블 (키오스크)
Comment=로그인 시 LP 턴테이블 비주얼라이저를 전체 화면으로 실행
Exec="${DEST}/scripts/kiosk.sh"
Icon=media-optical
Terminal=false
X-GNOME-Autostart-enabled=true
X-GNOME-Autostart-Delay=5
EOF
  else
    cat <<EOF
[Desktop Entry]
Type=Application
Name=LP 턴테이블
Comment=Spotify LP 턴테이블 비주얼라이저 (Ctrl+W 또는 Alt+F4로 닫기)
Exec="${DEST}/scripts/kiosk.sh"
Icon=media-optical
Terminal=false
Categories=AudioVideo;Audio;Player;
StartupNotify=false
EOF
  fi
}

s_desktop() {
  desktop_entry app | write_file "${APP}"
  if [[ "${AUTOSTART_ON}" -eq 1 ]]; then
    desktop_entry autostart | write_file "${AUTOSTART}"
  else
    rm -f "${AUTOSTART}"
  fi
  if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$(dirname "${APP}")" || true; fi
}

s_kiosk() {
  if command -v setsid >/dev/null 2>&1; then
    setsid -f "${DEST}/scripts/kiosk.sh" >/dev/null 2>&1 </dev/null
  else
    nohup "${DEST}/scripts/kiosk.sh" >/dev/null 2>&1 </dev/null &
  fi
}

fail_out() {
  cleanup_stage
  printf '\n'
  tui_fail "$1"
  exit 1
}

tui_section "3. 설치"
D="$(disp "${DEST}")"
if [[ "${MPRIS_OK}" -eq 1 ]]; then MPRIS_PLAN="$(disp "${MPRIS_UNIT}")"; else MPRIS_PLAN="MPRIS 브리지 건너뜀 (python3-gi 없음)"; fi
if [[ "${AUTOSTART_ON}" -eq 1 ]]; then AUTO_PLAN="$(disp "${AUTOSTART}") 작성"; else AUTO_PLAN="$(disp "${AUTOSTART}") 삭제 (자동 실행 끔)"; fi

STAGED=1
step "파일 준비" "$(disp "${SRC}") ${G_ARROW} ${D}/.staging (server, public, docs, scripts)" s_stage
[[ "${TUI_RC}" -eq 0 ]] || fail_out "파일을 준비하지 못했어요. 기존 설치는 그대로예요."
step "의존성 설치 (npm ci)" "${D}/.staging 에서 npm ci --omit=dev" s_npm
[[ "${TUI_RC}" -eq 0 ]] || fail_out "npm 설치에 실패했어요 (인터넷 연결 확인). 기존 설치는 그대로예요."

# Critical section: Ctrl-C is deferred until the new files are in place and the services run again.
CRITICAL=1
if [[ "${NO_SYSTEMD}" -eq 0 && -n "${OLD_VERSION}" ]]; then
  step "서비스 잠시 멈춤" "systemctl --user stop lp-turntable-mpris lp-turntable (실행 중일 때만)" s_stop
fi
step "새 버전으로 교체" "${D}/{$(IFS=,; echo "${ITEMS[*]}")} 교체 (chrome-profile 등 나머지는 그대로)" s_swap
if [[ "${TUI_RC}" -ne 0 ]]; then
  CRITICAL=0
  fail_out "파일을 교체하지 못했어요. 로그를 확인하세요: ${LOG}"
fi
STAGED=0
SERVICE_OK=1
if [[ "${NO_SYSTEMD}" -eq 0 ]]; then
  step "설정 파일 작성" "$(disp "${CONF}")"$'\n'"$(conf_text | grep -v '^#' | tr '\n' ' ')" s_conf
  [[ "${TUI_RC}" -eq 0 ]] || SERVICE_OK=0
  if [[ "${SERVICE_OK}" -eq 1 ]]; then
    step "systemd 서비스 등록" "$(disp "${UNIT}") (node: $(disp "${NODE:-?}"))"$'\n'"${MPRIS_PLAN}" s_units
    [[ "${TUI_RC}" -eq 0 ]] || SERVICE_OK=0
  fi
  if [[ "${SERVICE_OK}" -eq 1 ]]; then
    step "서비스 시작" "systemctl --user restart lp-turntable$([[ "${MPRIS_OK}" -eq 1 ]] && echo ' lp-turntable-mpris')" s_start
    [[ "${TUI_RC}" -eq 0 ]] || SERVICE_OK=0
  fi
fi
CRITICAL=0
if [[ "${PENDING_INT}" -eq 1 ]]; then
  tui_warn "중단 요청을 받아 교체까지 마치고 멈췄어요."
  exit 130
fi

if [[ "${NO_SYSTEMD}" -eq 0 ]]; then
  if [[ "${SERVICE_OK}" -eq 1 ]]; then
    step "상태 확인" "curl http://127.0.0.1:${PORT}/api/health ${G_ARROW} version ${VERSION}" s_health
    [[ "${TUI_RC}" -eq 0 ]] || SERVICE_OK=0
  fi
  step "앱 메뉴 · 자동 실행 항목" "$(disp "${APP}")"$'\n'"${AUTO_PLAN}" s_desktop
  [[ "${TUI_RC}" -eq 0 ]] || tui_warn "바탕화면 항목을 만들지 못했어요."
fi
if [[ "${SERVICE_OK}" -eq 0 ]]; then
  printf '\n'
  tui_fail "서비스가 응답하지 않아요."
  tui_cmd "journalctl --user -u lp-turntable -e"
  tui_hint "설치 기록: ${LOG}"
  exit 1
fi

# ------------------------------------------------------------------ 4. Spotify + summary

printf '\n'
tui_box "Spotify 앱 준비 (처음 한 번)" \
  "1. ${C_CYN}https://developer.spotify.com/dashboard${C_RST} 에서 앱을 만드세요." \
  "2. Redirect URI에 아래 주소를 그대로 넣으세요." \
  "   ${C_B}${C_ACC}${REDIRECT}${C_RST}" \
  "3. 사용할 API로 Web API를 고르고 저장하세요." \
  "4. 앱을 처음 켜면 Client ID를 붙여 넣는 화면이 나와요." \
  "" \
  "${C_GRY}${G_DOT} 재생 제어에는 Spotify Premium이 필요해요.${C_RST}" \
  "${C_GRY}${G_DOT} 개발 모드 앱은 최대 5명까지 써요. 다른 계정은${C_RST}" \
  "${C_GRY}  대시보드의 User Management에 추가하세요.${C_RST}"

if [[ "${START_ON}" -eq 1 ]]; then
  printf '\n'
  step "키오스크 실행" "$(disp "${DEST}")/scripts/kiosk.sh (백그라운드)" s_kiosk
  [[ "${TUI_RC}" -eq 0 ]] || tui_warn "키오스크를 띄우지 못했어요. 앱 메뉴에서 'LP 턴테이블'을 실행하세요."
fi

APP_URL="http://127.0.0.1:${PORT}/"
printf '\n'
if [[ "${DRY}" -eq 1 ]]; then
  TITLE="dry-run 끝 · 실제로 설치하려면 --dry-run 없이 실행하세요"
elif [[ -n "${OLD_VERSION}" ]]; then
  TITLE="업그레이드 완료 · LP 턴테이블 v${VERSION}"
else
  TITLE="설치 완료 · LP 턴테이블 v${VERSION}"
fi
if [[ "${NO_SYSTEMD}" -eq 1 ]]; then
  tui_box "${TITLE}" \
    "설치 폴더   $(disp "${DEST}")" \
    "직접 실행   PORT=${PORT} ${NODE:-node} $(disp "${DEST}")/server/index.js" \
    "앱 주소     ${APP_URL}" \
    "데모        ${APP_URL}?demo=1" \
    "설치 기록   ${LOG_SHOWN}"
else
  tui_box "${TITLE}" \
    "설치 폴더   $(disp "${DEST}")" \
    "앱 주소     ${C_CYN}${APP_URL}${C_RST}" \
    "데모        ${APP_URL}?demo=1" \
    "실행        앱 메뉴 'LP 턴테이블'$( [[ "${AUTOSTART_ON}" -eq 1 ]] && echo ', 로그인하면 자동')" \
    "" \
    "상태        systemctl --user status lp-turntable" \
    "다시 시작   systemctl --user restart lp-turntable" \
    "서비스 로그 journalctl --user -u lp-turntable -e" \
    "설정 파일   $(disp "${CONF}")" \
    "제거        $(disp "${DEST}")/scripts/uninstall.sh" \
    "설치 기록   ${LOG_SHOWN}"
fi
printf '\n'
