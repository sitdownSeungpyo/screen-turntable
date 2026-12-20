#!/usr/bin/env bash
# LP 턴테이블 설치 (사용자 단위, sudo 불필요). 다시 실행하면 제자리 업데이트 후 서비스를 재시작한다.
set -euo pipefail

if [[ "${EUID}" -eq 0 ]]; then
  echo "root로 실행하지 마세요. 일반 사용자로 실행하세요." >&2
  exit 1
fi

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${HOME}/.local/share/lp-turntable"
UNIT_DIR="${HOME}/.config/systemd/user"
UNIT="${UNIT_DIR}/lp-turntable.service"
MPRIS_UNIT="${UNIT_DIR}/lp-turntable-mpris.service"
PYTHON="/usr/bin/python3"
AUTOSTART="${HOME}/.config/autostart/lp-turntable-kiosk.desktop"
APP="${HOME}/.local/share/applications/lp-turntable.desktop"
NODE="/snap/bin/node"
NPM="/snap/bin/npm"
PORT=8765

[[ -x "${NODE}" ]] || { echo "Node가 없습니다: ${NODE}" >&2; exit 1; }
[[ -x "${NPM}" ]] || { echo "npm이 없습니다: ${NPM}" >&2; exit 1; }
command -v pw-record >/dev/null || { echo "pw-record가 없습니다 (pipewire-bin)." >&2; exit 1; }
[[ -f "${SRC}/package-lock.json" ]] || { echo "package-lock.json이 없습니다: ${SRC}" >&2; exit 1; }

echo "==> 파일 복사: ${SRC} -> ${DEST}"
mkdir -p "${DEST}"
if [[ "${SRC}" != "${DEST}" ]]; then
  for d in server public docs scripts; do
    if [[ -d "${SRC}/${d}" ]]; then
      if command -v rsync >/dev/null; then
        rsync -a --delete "${SRC}/${d}/" "${DEST}/${d}/"
      else
        rm -rf "${DEST:?}/${d}"
        cp -a "${SRC}/${d}" "${DEST}/${d}"
      fi
    fi
  done
  cp -f "${SRC}/package.json" "${SRC}/package-lock.json" "${DEST}/"
fi
chmod +x "${DEST}/scripts/"*.sh

echo "==> 의존성 설치 (npm ci --omit=dev)"
(cd "${DEST}" && PATH="/snap/bin:${PATH}" "${NPM}" ci --omit=dev --no-audit --no-fund)

echo "==> systemd 사용자 서비스 작성: ${UNIT}"
mkdir -p "${UNIT_DIR}"
# default.target: the user manager reaches it on every login (GNOME 46 included) without depending on
# graphical-session.target ordering. The helper needs no display; it only touches PipeWire (socket-activated,
# same user session) when a WebSocket client connects, so After=pipewire.service is enough.
cat > "${UNIT}" <<EOF
[Unit]
Description=LP Turntable visualizer helper (static server + PipeWire analysis)
After=pipewire.service wireplumber.service

[Service]
Type=simple
ExecStart=${NODE} %h/.local/share/lp-turntable/server/index.js
WorkingDirectory=%h/.local/share/lp-turntable
Environment=PORT=${PORT}
Environment=NODE_ENV=production
Environment=LPV_MPRIS_SOCK=%t/lp-turntable/mpris.sock
Restart=on-failure
RestartSec=3
KillMode=control-group
TimeoutStopSec=5

[Install]
WantedBy=default.target
EOF

# MPRIS bridge: Spotify desktop app -> helper, so changes made on another device show within ~1 s at no Web API
# cost. Must run unconfined (system python3 started by the user manager): the Spotify snap only talks MPRIS to
# unconfined peers, which the snap-confined Node helper is not. Optional: without it the page just polls.
MPRIS_OK=0
if [[ -x "${PYTHON}" ]] && "${PYTHON}" -I -c 'import gi; gi.require_version("Gio", "2.0"); from gi.repository import Gio' 2>/dev/null; then
  MPRIS_OK=1
  echo "==> systemd 사용자 서비스 작성: ${MPRIS_UNIT}"
  cat > "${MPRIS_UNIT}" <<EOF
[Unit]
Description=LP Turntable MPRIS bridge (Spotify desktop app -> helper, read-only)
PartOf=lp-turntable.service
After=lp-turntable.service

[Service]
Type=simple
ExecStart=${PYTHON} -I %h/.local/share/lp-turntable/server/mpris-bridge.py
Environment=LPV_MPRIS_SOCK=%t/lp-turntable/mpris.sock
Restart=on-failure
RestartSec=3
TimeoutStopSec=5

[Install]
WantedBy=lp-turntable.service
EOF
else
  echo "    python3-gi가 없어 MPRIS 브리지는 건너뜁니다 (곡 변경 반영은 폴링만 사용)." >&2
  rm -f "${MPRIS_UNIT}"
fi

echo "==> 서비스 활성화/재시작"
systemctl --user daemon-reload
systemctl --user enable lp-turntable.service
systemctl --user restart lp-turntable.service
if [[ "${MPRIS_OK}" -eq 1 ]]; then
  systemctl --user enable lp-turntable-mpris.service
  systemctl --user restart lp-turntable-mpris.service
fi

echo "==> 바탕화면 항목 작성"
mkdir -p "$(dirname "${AUTOSTART}")" "$(dirname "${APP}")"
cat > "${AUTOSTART}" <<EOF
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

cat > "${APP}" <<EOF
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
command -v update-desktop-database >/dev/null && update-desktop-database "$(dirname "${APP}")" >/dev/null 2>&1 || true

echo "==> 상태 확인"
for _ in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    echo "    health: $(curl -fsS "http://127.0.0.1:${PORT}/api/health")"
    echo "완료. 앱 메뉴의 'LP 턴테이블' 또는 다음 로그인 때 자동으로 실행됩니다."
    exit 0
  fi
  sleep 0.5
done
echo "경고: 서비스가 아직 응답하지 않습니다. 'journalctl --user -u lp-turntable -e'로 확인하세요." >&2
exit 1
