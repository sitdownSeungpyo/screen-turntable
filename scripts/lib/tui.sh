# shellcheck shell=bash
# LP 턴테이블 설치/제거 화면 도구 (순수 bash + ANSI). install.sh, uninstall.sh가 source 한다.
#
# 출력 모드
#   TUI_ANIM=1   stdout이 터미널이고 TERM이 dumb가 아니면: 스피너, 줄 덮어쓰기, 레코드 애니메이션
#   TUI_COLOR=1  위 조건 + NO_COLOR 미설정
#   그 외        한 줄씩 평문 출력 (로그 파일·CI·파이프)
# 대화형 질문은 TUI_INTERACTIVE=1(stdin이 터미널, --yes 아님)일 때만 묻고, 아니면 기본값을 쓴다.

TUI_ANIM=0
TUI_COLOR=0
TUI_INTERACTIVE=0
TUI_UTF8=0
TUI_LOG=/dev/null
TUI_STEP_PID=""

tui_init() { # tui_init <assume_yes 0|1>
  if [[ -t 1 && "${TERM:-dumb}" != "dumb" ]]; then TUI_ANIM=1; fi
  if [[ "${TUI_ANIM}" -eq 1 && -z "${NO_COLOR:-}" ]]; then TUI_COLOR=1; fi
  if [[ -t 0 && "${1:-0}" -eq 0 ]]; then TUI_INTERACTIVE=1; fi
  case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in *[Uu][Tt][Ff]-8* | *[Uu][Tt][Ff]8*) TUI_UTF8=1 ;; esac

  if [[ "${TUI_COLOR}" -eq 1 ]]; then
    C_RST=$'\e[0m' C_B=$'\e[1m' C_DIM=$'\e[2m' C_RED=$'\e[38;5;203m' C_GRN=$'\e[38;5;114m'
    C_YEL=$'\e[38;5;221m' C_CYN=$'\e[38;5;117m' C_ACC=$'\e[38;5;209m' C_GRY=$'\e[38;5;245m'
  else
    C_RST="" C_B="" C_DIM="" C_RED="" C_GRN="" C_YEL="" C_CYN="" C_ACC="" C_GRY=""
  fi
  if [[ "${TUI_UTF8}" -eq 1 ]]; then
    G_OK="✔" G_FAIL="✖" G_WARN="⚠" G_SKIP="○" G_ASK="?" G_DOT="•" G_ARROW="→" G_PTR="❯"
    G_SPIN=(⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏)
    B_TL="╭" B_TR="╮" B_BL="╰" B_BR="╯" B_H="─" B_V="│"
  else
    G_OK="v" G_FAIL="x" G_WARN="!" G_SKIP="-" G_ASK="?" G_DOT="*" G_ARROW="->" G_PTR=">"
    G_SPIN=('|' '/' '-' '\')
    B_TL="+" B_TR="+" B_BL="+" B_BR="+" B_H="-" B_V="|"
  fi
}

tui_cursor_hide() { [[ "${TUI_ANIM}" -eq 1 ]] && printf '\e[?25l'; return 0; }
tui_cursor_show() { [[ "${TUI_ANIM}" -eq 1 ]] && printf '\e[?25h'; return 0; }

# ------------------------------------------------------------------ text width / boxes

tui_strip() { printf '%s' "$1" | sed $'s/\e\\[[0-9;]*m//g'; }
tui_width() { # display width (Hangul = 2 columns)
  local loc="${LC_ALL:-${LC_CTYPE:-${LANG:-}}}"
  [[ "${TUI_UTF8}" -eq 1 ]] || loc=C.UTF-8
  tui_strip "$1" | LC_ALL="${loc:-C.UTF-8}" wc -L
}
tui_repeat() { local s="" i; for ((i = 0; i < $2; i++)); do s+="$1"; done; printf '%s' "${s}"; }

# tui_box <title> <line>... : rounded box sized to the widest line
tui_box() {
  local title="$1" w=0 l lw pad
  shift
  for l in "${title}" "$@"; do
    lw=$(tui_width "${l}")
    ((lw > w)) && w=${lw}
  done
  w=$((w + 2))
  local tw
  tw=$(tui_width "${title}")
  printf '  %s%s%s %s%s%s %s%s%s\n' "${C_GRY}" "${B_TL}${B_H}" "${C_RST}" "${C_B}" "${title}" "${C_RST}" \
    "${C_GRY}" "$(tui_repeat "${B_H}" $((w - tw - 3)))${B_TR}" "${C_RST}"
  for l in "$@"; do
    lw=$(tui_width "${l}")
    pad=$((w - lw - 1))
    printf '  %s%s%s %s%s%s%s%s\n' "${C_GRY}" "${B_V}" "${C_RST}" "${l}" "$(tui_repeat ' ' "${pad}")" "${C_GRY}" "${B_V}" "${C_RST}"
  done
  printf '  %s%s%s%s\n' "${C_GRY}" "${B_BL}" "$(tui_repeat "${B_H}" "${w}")${B_BR}" "${C_RST}"
}

tui_section() { printf '\n  %s%s%s\n' "${C_B}${C_ACC}" "$1" "${C_RST}"; }
tui_ok() { printf '  %s%s%s %s\n' "${C_GRN}" "${G_OK}" "${C_RST}" "$1"; }
tui_warn() { printf '  %s%s%s %s\n' "${C_YEL}" "${G_WARN}" "${C_RST}" "$1"; }
tui_fail() { printf '  %s%s%s %s\n' "${C_RED}" "${G_FAIL}" "${C_RST}" "$1"; }
tui_skip() { printf '  %s%s %s%s\n' "${C_GRY}" "${G_SKIP}" "$1" "${C_RST}"; }
tui_hint() { printf '      %s%s%s %s\n' "${C_GRY}" "${G_ARROW}" "${C_RST}" "$1"; }
tui_cmd() { printf '      %s$ %s%s\n' "${C_CYN}" "$1" "${C_RST}"; }

# ------------------------------------------------------------------ banner

# Vinyl record, 9 x 21 cells. a-l / A-L = groove cell in angular sector 0-11 (two shades), o = label,
# @ = spindle, . = empty. Each frame lights one sector (+ a trailing one), sectors advance clockwise.
TUI_RECORD=(
  "......CCCcddDDD......"
  "...BbbBCCcddDDEeeE..."
  ".AAbBbbBCCDDDEeeEeFF."
  ".AaAaAAoooooooFFfFfF."
  "AaAAaAaooo@ooogGgGGgG"
  ".LlLlLLoooooooGGgGgG."
  ".LLkKkkKJJJIIHhhHhGG."
  "...KkkKJJjjiIIHhhH..."
  "......JJJjjiIII......"
)
TUI_SECT_LO=(a b c d e f g h i j k l)

tui_record_frame() { # tui_record_frame <frame> <right-column text lines...>
  local f="$1" i t lo up tl tu glint trail g1 g2 lbl spin
  shift
  local -a side=("$@")
  lo="${TUI_SECT_LO[$((f % 12))]}"
  tl="${TUI_SECT_LO[$(((f + 11) % 12))]}"
  up="${lo^^}" tu="${tl^^}"
  if [[ "${TUI_UTF8}" -eq 1 ]]; then
    if [[ "${TUI_COLOR}" -eq 1 ]]; then
      glint=$'\e[38;5;252m█' trail=$'\e[38;5;243m█' g1=$'\e[38;5;236m█' g2=$'\e[38;5;238m█'
      lbl=$'\e[38;5;209m█' spin=$'\e[38;5;209;48;5;234m●\e[0m'
    else
      glint="█" trail="▓" g1="▒" g2="▒" lbl="░" spin="●"
    fi
  else
    glint="#" trail="+" g1=":" g2="." lbl="O" spin="o"
  fi
  for i in "${!TUI_RECORD[@]}"; do
    t="${TUI_RECORD[$i]}"
    t="${t//./ }"
    t="${t//${lo}/${glint}}"
    t="${t//${up}/${glint}}"
    t="${t//${tl}/${trail}}"
    t="${t//${tu}/${trail}}"
    t="${t//[abcdefghijkl]/${g1}}"
    t="${t//[ABCDEFGHIJKL]/${g2}}"
    t="${t//o/${lbl}}"
    t="${t//@/${spin}}"
    printf '   %s%s   %s\n' "${t}" "${C_RST}" "${side[$i]:-}"
  done
}

# tui_banner <title> <subtitle> <tagline> : spins the record ~1.5 s when animating, then leaves it on screen
tui_banner() {
  local -a side=("" "" "${C_B}$1${C_RST}" "${C_GRY}$2${C_RST}" "" "$3" "" "" "")
  local f n=${#TUI_RECORD[@]}
  printf '\n'
  if [[ "${TUI_ANIM}" -eq 1 ]]; then
    tui_cursor_hide
    for ((f = 0; f < 20; f++)); do
      ((f > 0)) && printf '\e[%dA' "${n}"
      tui_record_frame "${f}" "${side[@]}"
      sleep 0.075 || true
    done
    tui_cursor_show
  else
    tui_record_frame 0 "${side[@]}"
  fi
}

# ------------------------------------------------------------------ steps

tui_now() { printf '%s' "${EPOCHREALTIME/[.,]/}"; } # microseconds
tui_elapsed() { # tui_elapsed <start-us> -> "1.2s"
  local d=$((($(tui_now) - $1) / 100000))
  printf '%d.%ds' $((d / 10)) $((d % 10))
}

# tui_step <label> <command...>
#   Runs the command in a background subshell (errexit on, SIGINT ignored there), output -> TUI_LOG.
#   Exit 0 -> ✔, exit 3 -> ⚠ (the step called tui_step_warn "<reason>"), else ✖ + log tail.
#   Result in TUI_RC (0 for ✔/⚠); always returns 0. Call it as a plain command, never under if/||/&&:
#   bash ignores errexit inside anything started from such a context, even a background subshell.
TUI_WARN_FILE=""
TUI_RC=0
tui_step() {
  local label="$1" start rc=0 i=0 pid reason=""
  shift
  start=$(tui_now)
  TUI_WARN_FILE="$(mktemp)"
  printf '\n=== %s (%s) ===\n' "${label}" "$(date '+%H:%M:%S')" >>"${TUI_LOG}"
  (
    trap '' INT # Ctrl-C is the caller's call (on_int kills or defers the step), never a half-finished command
    set -e
    "$@"
  ) >>"${TUI_LOG}" 2>&1 </dev/null &
  pid=$!
  TUI_STEP_PID=${pid}
  if [[ "${TUI_ANIM}" -eq 1 ]]; then
    tui_cursor_hide
    while kill -0 "${pid}" 2>/dev/null; do
      printf '\r  %s%s%s %s %s%s%s\e[K' "${C_CYN}" "${G_SPIN[$((i % ${#G_SPIN[@]}))]}" "${C_RST}" "${label}" \
        "${C_GRY}" "$(tui_elapsed "${start}")" "${C_RST}"
      i=$((i + 1))
      sleep 0.08 || true # Ctrl-C kills the sleep; with errexit that must not end the script
    done
  fi
  while :; do # a trapped signal (Ctrl-C deferred by the caller) makes wait return early
    rc=0
    wait "${pid}" || rc=$?
    ((rc > 128)) && kill -0 "${pid}" 2>/dev/null && continue
    break
  done
  TUI_STEP_PID=""
  [[ -s "${TUI_WARN_FILE}" ]] && reason="$(head -n 1 "${TUI_WARN_FILE}")"
  rm -f "${TUI_WARN_FILE}"
  [[ "${TUI_ANIM}" -eq 1 ]] && printf '\r\e[K'
  local t
  t="${C_GRY}$(tui_elapsed "${start}")${C_RST}"
  if [[ "${rc}" -eq 0 ]]; then
    printf '  %s%s%s %s  %s\n' "${C_GRN}" "${G_OK}" "${C_RST}" "${label}" "${t}"
  elif [[ "${rc}" -eq 3 ]]; then
    printf '  %s%s%s %s  %s\n' "${C_YEL}" "${G_WARN}" "${C_RST}" "${label}" "${t}"
    [[ -n "${reason}" ]] && tui_hint "${reason}"
    rc=0
  else
    printf '  %s%s%s %s  %s\n' "${C_RED}" "${G_FAIL}" "${C_RST}" "${label}" "${t}"
    if [[ "${TUI_LOG}" != /dev/null ]]; then
      printf '      %s마지막 로그:%s\n' "${C_GRY}" "${C_RST}"
      tail -n 12 "${TUI_LOG}" | sed "s/^/      ${C_GRY}│${C_RST} /"
      printf '      %s전체 로그: %s%s\n' "${C_GRY}" "${TUI_LOG}" "${C_RST}"
    fi
  fi
  tui_cursor_show
  TUI_RC=${rc}
  return 0
}

tui_step_warn() { printf '%s\n' "$1" >"${TUI_WARN_FILE}"; exit 3; } # call inside a tui_step command

tui_kill_step() { # stop a running step (Ctrl-C)
  [[ -n "${TUI_STEP_PID}" ]] || return 0
  pkill -TERM -P "${TUI_STEP_PID}" 2>/dev/null || true
  kill -TERM "${TUI_STEP_PID}" 2>/dev/null || true
  wait "${TUI_STEP_PID}" 2>/dev/null || true
  TUI_STEP_PID=""
}

# ------------------------------------------------------------------ prompts

# tui_confirm <question> <default Y|N> <answer-label-yes> <answer-label-no> -> 0 = yes
# Arrow keys / Tab toggle, y / n pick, Enter confirms. Non-interactive: default, printed as an answered line.
tui_confirm() {
  local q="$1" def="$2" yes_l="${3:-예}" no_l="${4:-아니오}" sel key rest
  [[ "${def}" == "Y" ]] && sel=1 || sel=0
  if [[ "${TUI_INTERACTIVE}" -eq 1 && "${TUI_ANIM}" -eq 1 ]]; then
    tui_cursor_hide
    while :; do
      local a b
      if [[ "${sel}" -eq 1 ]]; then
        a="${C_ACC}${C_B}${G_PTR} 예${C_RST}" b="${C_GRY}  아니오${C_RST}"
      else
        a="${C_GRY}  예${C_RST}" b="${C_ACC}${C_B}${G_PTR} 아니오${C_RST}"
      fi
      printf '\r  %s%s%s %s   %s  %s  %s(←/→, Enter)%s\e[K' "${C_CYN}" "${G_ASK}" "${C_RST}" "${q}" "${a}" "${b}" "${C_GRY}" "${C_RST}"
      IFS= read -rsn1 key || { key=""; break; }
      case "${key}" in
        $'\e')
          IFS= read -rsn2 -t 0.05 rest || true
          case "${rest}" in '[C' | '[D' | '[A' | '[B') sel=$((1 - sel)) ;; esac
          ;;
        $'\t' | h | l) sel=$((1 - sel)) ;;
        y | Y) sel=1 && break ;;
        n | N) sel=0 && break ;;
        "") break ;;
      esac
    done
    tui_cursor_show
    printf '\r\e[K'
  elif [[ "${TUI_INTERACTIVE}" -eq 1 ]]; then
    local reply="" hint
    [[ "${sel}" -eq 1 ]] && hint="Y/n" || hint="y/N"
    printf '  %s %s [%s] ' "${G_ASK}" "${q}" "${hint}"
    IFS= read -r reply || reply=""
    case "${reply}" in [Yy] | [Yy][Ee][Ss] | 예) sel=1 ;; [Nn] | [Nn][Oo] | 아니오 | 아니요) sel=0 ;; esac
  fi
  local tag=""
  [[ "${TUI_INTERACTIVE}" -eq 1 ]] || tag=" ${C_GRY}(기본값)${C_RST}"
  if [[ "${sel}" -eq 1 ]]; then
    printf '  %s%s%s %s %s%s%s%s\n' "${C_GRN}" "${G_OK}" "${C_RST}" "${q}" "${C_B}" "${yes_l}" "${C_RST}" "${tag}"
    return 0
  fi
  printf '  %s%s%s %s %s%s%s%s\n' "${C_GRY}" "${G_SKIP}" "${C_RST}" "${q}" "${C_B}" "${no_l}" "${C_RST}" "${tag}"
  return 1
}

# tui_input <question> <default> -> prints the answer on stdout (prompt goes to the terminal on stderr)
tui_input() {
  local q="$1" def="$2" reply=""
  if [[ "${TUI_INTERACTIVE}" -eq 1 ]]; then
    local p
    if [[ "${TUI_COLOR}" -eq 1 ]]; then
      p="  "$'\001'"${C_CYN}"$'\002'"${G_ASK}"$'\001'"${C_RST}"$'\002'" ${q}: "
    else
      p="  ${G_ASK} ${q}: "
    fi
    IFS= read -r -e -i "${def}" -p "${p}" reply || reply=""
    [[ "${TUI_ANIM}" -eq 1 ]] && printf '\e[1A\r\e[K' >&2
  fi
  printf '%s' "${reply:-${def}}"
}
