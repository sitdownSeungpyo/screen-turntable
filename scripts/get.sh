#!/usr/bin/env bash
# LP 턴테이블 한 줄 설치:
#   curl -fsSL https://raw.githubusercontent.com/sitdownSeungpyo/screen-turntable/main/scripts/get.sh | bash
#   curl -fsSL .../get.sh | bash -s -- --version v0.0.1 --yes      (나머지 옵션은 설치 마법사로 전달)
# 릴리스 압축 파일을 임시 폴더에 받아 풀고, 터미널을 다시 연결해(</dev/tty) 설치 마법사를 실행한다. sudo는 쓰지 않는다.
# 시험용 환경 변수: LPV_TARBALL_URL (받을 주소, file:// 가능)
set -euo pipefail

LPV_VERSION_PINNED="v0.0.1"
REPO="sitdownSeungpyo/screen-turntable"

main() {
  local version="${LPV_VERSION_PINNED}" args=() url tmp src rc=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --version) [[ $# -ge 2 ]] || { echo "--version 뒤에 태그가 필요해요 (예: v0.0.1, main)." >&2; return 2; }; version="$2"; shift ;;
      --version=*) version="${1#*=}" ;;
      *) args+=("$1") ;;
    esac
    shift
  done
  [[ "${version}" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "잘못된 버전 이름: ${version}" >&2; return 2; }

  local b="" d="" g="" r=""
  if [[ -t 2 && -z "${NO_COLOR:-}" && "${TERM:-dumb}" != "dumb" ]]; then
    b=$'\e[1m' d=$'\e[2m' g=$'\e[38;5;114m' r=$'\e[0m'
  fi
  say() { printf '  %s\n' "$*" >&2; }

  if [[ "${EUID}" -eq 0 ]]; then
    say "root로 실행하지 마세요. 일반 사용자로 실행하세요 (sudo 없이)."
    return 1
  fi
  if [[ "$(uname -s)" != "Linux" ]]; then
    say "Linux에서만 설치할 수 있어요."
    return 1
  fi

  if [[ "${version}" == "main" ]]; then
    url="https://github.com/${REPO}/archive/refs/heads/main.tar.gz"
  else
    url="https://github.com/${REPO}/archive/refs/tags/${version}.tar.gz"
  fi
  url="${LPV_TARBALL_URL:-${url}}"

  tmp="$(mktemp -d "${TMPDIR:-/tmp}/lp-turntable-get.XXXXXX")"
  # shellcheck disable=SC2064
  trap "rm -rf '${tmp}'" EXIT
  trap 'exit 130' INT TERM HUP

  printf '\n' >&2
  say "${b}LP 턴테이블${r} ${d}${version}${r} 받는 중…"
  say "${d}${url}${r}"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 --connect-timeout 15 -o "${tmp}/src.tar.gz" "${url}" || { say "받지 못했어요. 인터넷 연결과 버전 이름을 확인하세요."; return 1; }
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "${tmp}/src.tar.gz" "${url}" || { say "받지 못했어요. 인터넷 연결과 버전 이름을 확인하세요."; return 1; }
  else
    say "curl이나 wget이 필요해요: sudo apt install -y curl"
    return 1
  fi

  src="${tmp}/src"
  mkdir -p "${src}"
  tar -xzf "${tmp}/src.tar.gz" -C "${src}" --strip-components=1 --no-same-owner \
    || { say "압축을 풀지 못했어요 (받은 파일이 올바르지 않아요)."; return 1; }
  if [[ ! -f "${src}/scripts/install.sh" || ! -f "${src}/scripts/lib/tui.sh" || ! -f "${src}/package.json" ]]; then
    say "받은 파일에 설치 마법사가 없어요: ${url}"
    return 1
  fi
  say "${g}✔${r} 받았어요 $(du -sh "${tmp}/src.tar.gz" 2>/dev/null | cut -f1)"

  # curl | bash: stdin is the script itself, so give the wizard the terminal back for its questions.
  if (exec </dev/tty) 2>/dev/null; then
    bash "${src}/scripts/install.sh" "${args[@]}" </dev/tty || rc=$?
  else
    bash "${src}/scripts/install.sh" "${args[@]}" </dev/null || rc=$?
  fi
  return "${rc}"
}

main "$@"
