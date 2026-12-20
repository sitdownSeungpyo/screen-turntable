#!/usr/bin/env bash
# LP 턴테이블 제거. 설치 폴더 삭제는 확인 후에만, Chrome 프로필은 별도 확인 후에만 지운다.
set -euo pipefail

if [[ "${EUID}" -eq 0 ]]; then
  echo "root로 실행하지 마세요." >&2
  exit 1
fi

DEST="${HOME}/.local/share/lp-turntable"
UNIT="${HOME}/.config/systemd/user/lp-turntable.service"
MPRIS_UNIT="${HOME}/.config/systemd/user/lp-turntable-mpris.service"
AUTOSTART="${HOME}/.config/autostart/lp-turntable-kiosk.desktop"
APP="${HOME}/.local/share/applications/lp-turntable.desktop"

ask() { # ask "질문" -> 0 if yes; non-interactive => no
  local reply=""
  [[ -t 0 ]] || return 1
  read -r -p "$1 [y/N] " reply || return 1
  [[ "${reply}" =~ ^[Yy]([Ee][Ss])?$ ]]
}

echo "==> 서비스 중지/비활성화"
systemctl --user disable --now lp-turntable-mpris.service 2>/dev/null || true
systemctl --user disable --now lp-turntable.service 2>/dev/null || true
rm -f "${MPRIS_UNIT}" "${UNIT}"
systemctl --user daemon-reload
systemctl --user reset-failed lp-turntable-mpris.service lp-turntable.service 2>/dev/null || true

echo "==> 바탕화면 항목 삭제"
rm -f "${AUTOSTART}" "${APP}"
command -v update-desktop-database >/dev/null && update-desktop-database "$(dirname "${APP}")" >/dev/null 2>&1 || true

if [[ -d "${DEST}" ]]; then
  if ask "설치 폴더(${DEST})를 삭제할까요?"; then
    if [[ -d "${DEST}/chrome-profile" ]] && ! ask "Chrome 프로필(로그인 정보 포함)도 삭제할까요?"; then
      find "${DEST}" -mindepth 1 -maxdepth 1 ! -name chrome-profile -exec rm -rf {} +
      echo "    Chrome 프로필은 남겨 두었습니다: ${DEST}/chrome-profile"
    else
      rm -rf "${DEST:?}"
      echo "    삭제했습니다: ${DEST}"
    fi
  else
    echo "    설치 폴더를 남겨 두었습니다: ${DEST}"
  fi
fi
echo "제거 완료."
