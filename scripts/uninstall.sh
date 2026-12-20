#!/usr/bin/env bash
# LP 턴테이블 제거. 서비스·바탕화면 항목·설정·프로그램 파일을 지운다.
# Chrome 프로필(Spotify 로그인 정보)은 --purge 일 때만 지운다.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/tui.sh
. "${HERE}/lib/tui.sh"

CONFIG_HOME="${XDG_CONFIG_HOME:-${HOME}/.config}"
DATA_HOME="${XDG_DATA_HOME:-${HOME}/.local/share}"
CONF_DIR="${CONFIG_HOME}/lp-turntable"
CONF="${CONF_DIR}/env"
UNIT="${CONFIG_HOME}/systemd/user/lp-turntable.service"
MPRIS_UNIT="${CONFIG_HOME}/systemd/user/lp-turntable-mpris.service"
AUTOSTART="${CONFIG_HOME}/autostart/lp-turntable-kiosk.desktop"
APP="${DATA_HOME}/applications/lp-turntable.desktop"
LOG_DIR="${XDG_CACHE_HOME:-${HOME}/.cache}/lp-turntable"
ITEMS=(server public docs scripts node_modules package.json package-lock.json CHANGELOG.md .staging .old)

YES=0 PURGE=0 DRY=0 OPT_PREFIX=""
usage() {
  cat <<EOF
LP 턴테이블 제거

사용법: uninstall.sh [옵션]

  -y, --yes      묻지 않고 제거
      --purge    Chrome 프로필(로그인 정보)과 설치 기록까지 모두 삭제
      --prefix DIR  설치 폴더 (기본: 설정 파일에 적힌 곳, 없으면 ~/.local/share/lp-turntable)
      --dry-run  지우지 않고 할 일만 보여 줌
  -h, --help     이 도움말
EOF
}
while [[ $# -gt 0 ]]; do
  case "$1" in
    -y | --yes) YES=1 ;;
    --purge) PURGE=1 ;;
    --dry-run) DRY=1 ;;
    --prefix) [[ $# -ge 2 ]] || { echo "--prefix 뒤에 폴더가 필요해요." >&2; exit 2; }; OPT_PREFIX="$2"; shift ;;
    --prefix=*) OPT_PREFIX="${1#*=}" ;;
    -h | --help) usage; exit 0 ;;
    *) echo "알 수 없는 옵션: $1 ('uninstall.sh --help' 참고)" >&2; exit 2 ;;
  esac
  shift
done

tui_init "${YES}"
trap 'tui_cursor_show' EXIT
trap 'tui_kill_step; tui_cursor_show; printf "\n"; tui_warn "중단했어요."; exit 130' INT TERM HUP
disp() { local p="$1"; [[ "${p}" == "${HOME}"* ]] && p="~${p#"${HOME}"}"; printf '%s' "${p}"; }

if [[ "${EUID}" -eq 0 ]]; then
  tui_fail "root로 실행하지 마세요."
  exit 1
fi

PREFIX_CONF=""
[[ -f "${CONF}" ]] && PREFIX_CONF="$(sed -n 's/^LPV_PREFIX=//p' "${CONF}" | tail -n 1)"
PROFILE_CONF=""
[[ -f "${CONF}" ]] && PROFILE_CONF="$(sed -n 's/^LPV_CHROME_PROFILE=//p' "${CONF}" | tail -n 1)"
DEST="${OPT_PREFIX:-${PREFIX_CONF:-${DATA_HOME}/lp-turntable}}"
DEST="${DEST%/}"
case "${DEST}" in "" | / | "${HOME}" | /usr | /usr/* | /etc | /etc/*) tui_fail "이 폴더는 지울 수 없어요: ${DEST}"; exit 1 ;; esac
PROFILE="${PROFILE_CONF:-${DEST}/chrome-profile}"

tui_banner "LP 턴테이블 제거" "uninstall" "서비스와 파일을 정리해요"
printf '\n'
[[ "${DRY}" -eq 1 ]] && tui_warn "${C_B}dry-run${C_RST}: 아무것도 지우지 않고 할 일만 보여 드려요."

tui_section "지울 것"
tui_hint "서비스      lp-turntable, lp-turntable-mpris (systemd 사용자 서비스)"
tui_hint "바탕화면    $(disp "${APP}"), $(disp "${AUTOSTART}")"
tui_hint "설정        $(disp "${CONF_DIR}")"
tui_hint "프로그램    $(disp "${DEST}")"
if [[ "${PURGE}" -eq 1 ]]; then
  tui_hint "Chrome 프로필 $(disp "${PROFILE}") ${C_RED}(--purge: 로그인 정보도 삭제)${C_RST}"
  tui_hint "설치 기록   $(disp "${LOG_DIR}")"
else
  tui_hint "Chrome 프로필은 남겨 둬요 ($(disp "${PROFILE}")). 모두 지우려면 --purge"
fi
printf '\n'

if [[ "${DRY}" -eq 0 ]]; then
  if [[ "${YES}" -eq 0 && "${TUI_INTERACTIVE}" -eq 0 ]]; then
    tui_fail "확인할 수 있는 터미널이 아니에요. 정말 지우려면 --yes 를 붙이세요."
    exit 1
  fi
  if [[ "${YES}" -eq 0 ]]; then
    tui_confirm "LP 턴테이블을 제거할까요?" N "제거" "취소" || { tui_hint "취소했어요. 바뀐 것은 없어요."; exit 0; }
  fi
fi

u_services() {
  if ! systemctl --user show-environment >/dev/null 2>&1; then
    rm -f "${MPRIS_UNIT}" "${UNIT}"
    tui_step_warn "systemctl --user를 쓸 수 없어 서비스 파일만 지웠어요."
  fi
  systemctl --user disable --now lp-turntable-mpris.service 2>/dev/null || true
  systemctl --user disable --now lp-turntable.service 2>/dev/null || true
  rm -f "${MPRIS_UNIT}" "${UNIT}"
  systemctl --user daemon-reload
  systemctl --user reset-failed lp-turntable-mpris.service lp-turntable.service 2>/dev/null || true
}
u_desktop() {
  rm -f "${AUTOSTART}" "${APP}"
  if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$(dirname "${APP}")" || true; fi
}
u_files() {
  local item
  rm -rf "${CONF_DIR:?}"
  if [[ -d "${DEST}" ]]; then
    for item in "${ITEMS[@]}"; do rm -rf "${DEST:?}/${item}"; done
    if [[ "${PURGE}" -eq 1 ]]; then
      rm -rf "${DEST:?}/chrome-profile"
    fi
    rmdir "${DEST}" 2>/dev/null || true
  fi
  if [[ "${PURGE}" -eq 1 ]]; then
    rm -rf "${PROFILE:?}" "${LOG_DIR:?}"
  fi
  if [[ -d "${DEST}" ]]; then echo "kept: $(ls -A "${DEST}" | tr '\n' ' ')"; fi
}

tui_section "제거"
for s in "서비스 멈추고 해제:u_services" "앱 메뉴 · 자동 실행 항목 삭제:u_desktop" "설정 · 프로그램 파일 삭제:u_files"; do
  if [[ "${DRY}" -eq 1 ]]; then
    tui_skip "${s%%:*}"
    continue
  fi
  tui_step "${s%%:*}" "${s##*:}"
  [[ "${TUI_RC}" -eq 0 ]] || { tui_fail "제거 중 오류가 났어요."; exit 1; }
done

printf '\n'
if [[ "${DRY}" -eq 1 ]]; then
  tui_ok "dry-run 끝. 실제로 지우려면 --dry-run 없이 실행하세요."
elif [[ "${PURGE}" -eq 0 && -d "${PROFILE}" ]]; then
  tui_ok "제거했어요. Chrome 프로필은 남겨 뒀어요: $(disp "${PROFILE}")"
else
  tui_ok "제거했어요."
fi
printf '\n'
