<div align="center">

# screen-turntable

**Spotify에서 재생 중인 음악을, 화면 속 LP 턴테이블 위에 올려 드려요.**

![Version](https://img.shields.io/badge/version-0.0.1-blue)
![Node](https://img.shields.io/badge/Node-%E2%89%A5%2020-339933?logo=nodedotjs&logoColor=white)
![Linux](https://img.shields.io/badge/Linux-Ubuntu%20%2B%20PipeWire-E95420?logo=linux&logoColor=white)
![Spotify Premium](https://img.shields.io/badge/Spotify-Premium%20필요-1DB954)

<img src="docs/screens/main-1920.png" alt="앨범 색으로 물든 배경 위에서 돌아가는 LP와 톤암" width="880">

[변경 기록](CHANGELOG.md) · [설치 가이드](docs/INSTALL.md)

</div>

> 비공식 팬 프로젝트입니다. Spotify와 제휴하거나 보증을 받은 프로젝트가 아니며, Spotify 로고는 사용하지 않습니다.

## 소개

전용 음악 화면에 띄워 두는 LP 턴테이블 비주얼라이저예요.

- 재생하면 레코드가 돌고, 일시정지하면 멈춰요.
- 레코드 가운데 레이블에는 앨범 아트가, 배경에는 앨범에서 뽑은 색이 깔려요.
- PipeWire로 나오는 소리를 분석해서 음악에 맞춰 화면이 반응해요.
- 재생은 Spotify 웹 API로 제어하고, Spotify 데스크톱 앱이 실제 재생 기기가 돼요.

## 주요 기능

- **톤암**: 헤드셸을 잡아 끌어 올리면 암이 들리고, 레코드 위에 놓으면 그 지점으로 이동해 재생해요. 레코드 밖에 놓으면 암이 제자리로 가고 일시정지해요. 암 뿌리(받침과 큐 레버)를 누르면 들었다 내렸다 해요.
- **잡으면 멈춤**: 돌아가는 레코드를 손으로 가만히 누르면 멈추고(일시정지), 놓으면 다시 돌아가며 재생돼요.
- **스크래치 탐색**: 레코드를 빙글 돌리면 재생 위치가 따라 움직여요.
- **튕겨서 곡 넘기기**: 레코드를 왼쪽으로 빠르게 튕기면 다음 곡, 오른쪽이면 이전 곡이에요.
- **레코드 상자**: 지금 대기열, 내 플레이리스트, 좋아요 표시한 곡, 최근 재생, 검색 탭이 있어요.
- **검색**: 입력 전에는 최근 들은 음악, 자주 듣는 곡, 내 플레이리스트, 저장한 앨범이 먼저 보여요. 곡을 골라 올리면 그 곡이 속한 앨범 문맥으로 재생돼서 뒤 곡들이 이어져요.
- **좋아요와 플레이리스트**: 좋아요 저장/취소, 원하는 플레이리스트에 곡 추가.
- **33 / 45 회전 속도, 볼륨**: 33과 45는 화면 속 레코드의 회전 속도만 바꿔요. 음악 재생 속도는 그대로예요.
- **밤 모드**: 10분 동안 재생도 입력도 없으면 화면이 어두워지고 작은 시계가 떠요. 입력이나 재생으로 바로 깨어나요.
- **전체 화면 키오스크**: GNOME 상단 바와 독까지 덮는 전체 화면 (X11).
- **즉시 반영**: Spotify 데스크톱 앱의 MPRIS 변화를 받아서, 다른 기기에서 곡을 바꿔도 보통 1초 안팎에 화면이 따라와요.
- **요청 한도에 안전한 폴링**: 재생 중 10초, 일시정지 30초, 밤 모드 60초, 화면이 가려지면 0회. 429를 받으면 Retry-After가 끝날 때까지 Spotify에 아무것도 보내지 않아요.

<table>
  <tr>
    <td width="50%"><img src="docs/screens/search-home.png" alt="검색 탭 첫 화면"><br><sub>검색 탭: 입력 전 첫 화면</sub></td>
    <td width="50%"><img src="docs/screens/search-results.png" alt="검색 결과"><br><sub>검색 결과: 곡 / 앨범 / 아티스트 / 플레이리스트</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screens/tonearm-closeup.png" alt="톤암 클로즈업"><br><sub>톤암 클로즈업</sub></td>
  </tr>
</table>

## 요구 사항

| 항목 | 내용 |
|---|---|
| OS | Ubuntu 등 Linux, PipeWire (`pw-record` 필요) |
| 세션 | 전체 화면 도우미는 X11 세션에서만 동작 (`xprop`, python3 사용) |
| Node | 20 이상 (PATH의 `node`, snap, `/usr/local/bin`, `/usr/bin` 순으로 찾아요) |
| 브라우저 | Google Chrome 또는 Chromium (`google-chrome`, `google-chrome-stable`, `chromium`, `chromium-browser` 순으로 자동 감지. 다른 경로는 설정 파일에 `LPV_BROWSER=/경로`) |
| MPRIS 브리지 (선택) | `python3` + `gi` (PyGObject). 없으면 건너뛰고 폴링만 사용 |
| Spotify | Premium 계정 + Spotify 데스크톱 앱 (재생 기기, MPRIS 소스) |

## 시작하기

### 1. 설치

한 줄로 설치해요. v0.0.1 릴리스를 받아 설치 마법사를 실행해요. sudo는 쓰지 않아요.

```bash
curl -fsSL https://raw.githubusercontent.com/sitdownSeungpyo/screen-turntable/main/scripts/get.sh | bash
```

저장소를 받아서 설치해도 돼요.

```bash
git clone git@github.com:sitdownSeungpyo/screen-turntable.git && cd screen-turntable && ./install.sh
# HTTPS: git clone https://github.com/sitdownSeungpyo/screen-turntable.git
```

<div align="center">
<img src="docs/screens/installer.png" alt="터미널 설치 마법사" width="640">
</div>

설치 마법사는 이 순서로 진행해요.

1. **점검**: Linux, Node 20 이상, npm, PipeWire(`pw-record`), curl, Chrome/Chromium, python3-gi(선택), X11/Wayland, systemd 사용자 서비스. 빠진 것은 설치 명령을 보여 주고 실행할지 물어봐요.
2. **선택**: 로그인할 때 자동 실행, 설치 후 바로 실행, 포트 (기본 8765).
3. **설치**: 새 파일을 먼저 준비한 뒤 교체해서, 중간에 실패하거나 Ctrl-C를 눌러도 기존 설치는 그대로예요.
4. **Spotify 앱 준비 안내 상자**와 **요약** (주소, 서비스 명령, 제거 명령, 설치 기록).

터미널이 아닌 곳(파이프, CI)에서는 색과 애니메이션 없이 기본값으로 진행해요. 각 단계의 출력은 `~/.cache/lp-turntable/install-<날짜>.log`에 남아요.

**설치 옵션** (`install.sh`, `get.sh`에 그대로 붙여요. `get.sh`는 `bash -s -- <옵션>` 형태)

| 옵션 | 설명 |
|---|---|
| `-y`, `--yes` | 묻지 않고 기본값으로 설치 |
| `--no-autostart` | 로그인할 때 자동 실행하지 않음 |
| `--no-start` | 설치 후 바로 실행하지 않음 |
| `--port N` | 도우미 포트 (기본 8765, 1024~65535) |
| `--prefix DIR` | 설치 폴더 (기본 `~/.local/share/lp-turntable`) |
| `--no-systemd` | 파일 복사와 npm 설치만 (시험용) |
| `--dry-run` | 바꾸지 않고 할 일만 보여 줌 |
| `--version <태그\|main>` | `get.sh` 전용. 받을 버전 (기본 `v0.0.1`) |

**업그레이드**: 설치 명령을 다시 실행해요. 포트, 설치 폴더, Chrome 프로필(로그인 정보)은 그대로 두고 프로그램 파일만 바꿔요. 포트를 바꾸면 앱 주소가 달라져서 Client ID를 다시 넣고 로그인해야 해요.

**제거**: 아래 명령을 실행해요. 서비스와 바탕화면 항목, 설정, 프로그램 파일을 지워요.

```bash
~/.local/share/lp-turntable/scripts/uninstall.sh            # 확인 후 제거, Chrome 프로필은 남김
~/.local/share/lp-turntable/scripts/uninstall.sh --purge    # Chrome 프로필(로그인 정보)과 설치 기록까지 삭제
```

| 옵션 | 설명 |
|---|---|
| `-y`, `--yes` | 묻지 않고 제거 (터미널이 아니면 필수) |
| `--purge` | Chrome 프로필과 설치 기록까지 삭제 |
| `--prefix DIR` | 설치 폴더 (기본은 설정 파일에 적힌 곳) |
| `--dry-run` | 지울 것만 보여 줌 |

설치 위치, 설정 파일(`~/.config/lp-turntable/env`) 등 자세한 내용은 [설치 가이드](docs/INSTALL.md)에 있어요.

### 2. Spotify 앱 만들기

1. [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)에서 앱을 만들어요.
2. **Redirect URI**에 정확히 `http://127.0.0.1:8765/callback` 을 넣어요. `--port`로 포트를 바꿨다면 `http://127.0.0.1:<포트>/callback` 으로 맞춰요.
3. 사용할 API에서 **Web API**를 체크하고 저장해요.
4. 앱 설정에서 **Client ID**를 복사해 둬요.

Development mode 제한이 있어요. 앱을 만든 계정이 Premium이어야 하고, 다른 사람은 대시보드의 User Management에 추가해야 해요 (최대 5명).

### 3. 첫 실행과 로그인

앱 메뉴에서 **LP 턴테이블**을 열면 첫 화면(온보딩)이 나와요.

1. 위 2번에서 복사한 **Client ID**를 입력칸에 붙여 넣어요. (Redirect URI 복사 버튼도 있어요.)
2. **Spotify로 로그인**을 눌러 권한을 허용해요.

Spotify 데스크톱 앱이 켜져 있고 재생 중이어야 화면에 곡이 올라와요.

### 4. 데모 모드

Spotify 없이 둘러보려면 헬퍼가 떠 있는 상태에서 아래 주소를 열어요.

```
http://127.0.0.1:8765/?demo=1
```

포트를 바꿨다면 주소의 포트도 바꿔요.

## 사용 방법

### 마우스와 터치

| 동작 | 결과 |
|---|---|
| 헤드셸(암 끝)을 잡아 레코드 위에 놓기 | 그 위치로 이동해 재생 |
| 헤드셸을 잡아 레코드 밖에 놓기 | 암이 제자리로 돌아가고 일시정지 |
| 암 뿌리 / 큐 레버 클릭 | 암 들기(일시정지) / 내리기(재생) |
| 돌아가는 레코드를 가만히 누르기 (약 0.2초) | 레코드 정지 + 일시정지, 놓으면 다시 재생 |
| 레코드를 원을 그리며 돌리기 | 스크래치 탐색 |
| 레코드를 왼쪽 / 오른쪽으로 빠르게 튕기기 | 다음 곡 / 이전 곡 |

### 키보드

| 키 | 동작 |
|---|---|
| `Space` | 재생 / 일시정지 |
| `←` `→` | 10초 뒤로 / 앞으로 |
| `↑` `↓` | 볼륨 +5 / -5 |
| `N` `P` | 다음 곡 / 이전 곡 |
| `C` | 레코드 상자 열기 / 닫기 |
| `R` | 33 / 45 회전 전환 |
| `F` | 전체 화면 켜기 / 끄기 |
| `L` | 좋아요 저장 / 취소 |
| `[` `]` | 화면 지연 보정 -10 ms / +10 ms |

레코드 상자가 열려 있을 때는 다음 키가 우선해요.

| 키 | 동작 |
|---|---|
| `←` `→` | 커버 넘기기 |
| `↑` 또는 `Enter` | 커버 집기, 한 번 더 누르면 재생 |
| `↓` | 집은 커버 내려놓기 |
| `1` ~ `5` | 탭 전환 (대기열, 플레이리스트, 좋아요, 최근 재생, 검색) |
| `/` | 검색 탭으로 이동 |
| `Esc` | 뒤로 / 닫기 |

한글 입력 상태에서도 단축키는 동작해요. 검색창에 입력하는 중에는 단축키가 꺼져요.

### 레코드 상자

하단의 상자 버튼(또는 `C`)으로 열어요. 커버를 클릭해 집어 올린 뒤 **턴테이블에 올리기**를 누르거나 레코드 위로 끌어다 놓아요. 검색 탭은 두 글자 이상 입력하면 검색하고, 입력 전에는 첫 화면의 가로 목록이 보여요.

### 조작 막대와 전체 화면

마우스를 움직이면 아래쪽에 조작 막대가 나타나고, 3초 동안 입력이 없으면 숨어요. 막대에는 이전/재생/다음, 좋아요, 플레이리스트 추가, 33/45, 볼륨, 레코드 상자, 전체 화면, 설정 버튼이 있어요. 설정에서 화면 지연 보정(0~600 ms), 화질(높음/절전), 로그아웃, Client ID 재설정을 할 수 있어요. 키오스크 창은 `Ctrl+W` 또는 `Alt+F4`로 닫아요.

<div align="center">
<img src="docs/screens/controls-visible.png" alt="조작 막대가 보이는 화면" width="720">
</div>

## 관리

```bash
systemctl --user status lp-turntable          # 상태
systemctl --user restart lp-turntable         # 재시작
systemctl --user status lp-turntable-mpris    # MPRIS 브리지 상태
journalctl --user -u lp-turntable -e          # 로그
```

설정은 `~/.config/lp-turntable/env` 에 있어요 (`PORT`, `LPV_PREFIX`, `LPV_CHROME_PROFILE`). 바꾼 뒤에는 서비스를 재시작해요.

업그레이드와 제거는 [시작하기](#1-설치)를 참고하세요.

## 동작 구조

<details>
<summary>펼쳐서 보기</summary>

```mermaid
flowchart LR
  SP[Spotify Web API] <-- "/sp/v1 프록시" --> H
  PW[PipeWire 모니터] -- "pw-record" --> H
  APP[Spotify 데스크톱 앱] -- MPRIS --> B[mpris-bridge.py]
  B -- "Unix 소켓" --> H
  H["헬퍼 (Node, 127.0.0.1:8765)"] -- "정적 파일 / WebSocket" --> C[Chrome 앱 창]
  H -- "EWMH 전체 화면" --> C
```

**헬퍼** (`server/index.js`)
- `public/` 정적 서버 (SPA, `/callback`도 같은 페이지)
- `/sp/v1/*`: Spotify 웹 API 프록시. 토큰은 로그에 남기지 않고, 429를 받으면 `Retry-After` 동안 Spotify로 요청을 보내지 않고 직접 429로 답해요. 상태는 `/api/spotify-status`.
- `/img?u=`: Spotify 이미지 프록시 (`*.scdn.co`, `*.spotifycdn.com`만 허용). 같은 출처라 캔버스에서 색을 뽑을 수 있어요.
- `ws://127.0.0.1:8765/ws`: `pw-record`로 받은 소리를 FFT/비트 분석해 약 60프레임/초로 전송. 클라이언트가 없으면 캡처를 멈춰요.
- `/api/window`, `/api/window/fullscreen`: X11 창 관리자(EWMH)로 키오스크 창만 전체 화면 전환.
- `/api/health`: 캡처, 클라이언트 수, MPRIS 연결 상태.

**MPRIS 브리지** (`server/mpris-bridge.py`)
- Spotify 데스크톱 앱(snap)은 제한 없는 프로세스에만 MPRIS로 응답해서, 별도 프로세스로 읽기 전용으로 동작해요. 변화가 생기면 헬퍼의 소켓으로 보내고, 헬퍼가 WebSocket으로 화면에 전달해요.

**프런트엔드** (`public/js`)
- `player.js` 재생 상태와 명령, `deck.js` 레코드/톤암 상태, `render/` 캔버스 렌더링, `interact/` 제스처, `ui/` 레코드 상자·조작 막대·설정·밤 모드·온보딩, `lib/schedule.js` 폴링 예산.

자세한 규격은 [`docs/PROTOCOL.md`](docs/PROTOCOL.md), 디자인 노트는 [`docs/DESIGN.md`](docs/DESIGN.md)에 있어요.

</details>

## 문제 해결

<details>
<summary>펼쳐서 보기</summary>

**"Spotify 요청 한도에 걸렸어요. 약 N분 뒤에 다시 돼요"**
Spotify가 429(요청 과다)를 돌려준 상태예요. 헬퍼가 표시된 시간 동안 모든 요청을 막고 있으니 기다리면 자동으로 풀려요. 페이지를 새로 고쳐도 그 시간 동안은 요청을 보내지 않아요.

**새 권한이 필요하다며 다시 로그인하라고 나와요**
기능이 추가되며 필요한 권한(스코프)이 늘어난 경우예요. 예를 들어 검색 첫 화면의 "자주 듣는 곡"은 `user-top-read`가 필요해요. 안내에 따라 다시 로그인하면 돼요. 요청하는 권한은 `user-read-playback-state`, `user-modify-playback-state`, `user-read-currently-playing`, `user-read-recently-played`, `user-top-read`, `playlist-read-private`, `playlist-read-collaborative`, `user-library-read`, `user-library-modify`, `playlist-modify-private`, `playlist-modify-public` 이에요.

**전체 화면이 GNOME 상단 바와 독을 가리지 않아요**
창 관리자를 통한 전체 화면은 X11 세션에서만 동작해요. Wayland 세션이면 브라우저의 일반 전체 화면(Fullscreen API)으로 대체돼요. 로그인 화면에서 "Ubuntu on Xorg"를 선택해 보세요.

**음악에 화면이 반응하지 않아요**
- `pw-record`가 있는지(`pipewire-bin`) 확인해요. 없으면 설치 마법사가 중단돼요.
- `curl http://127.0.0.1:8765/api/health` 의 `capture` 값을 확인해요 (`running` / `idle` / `error`).
- 블루투스 스피커처럼 소리가 늦게 나오면 설정의 화면 지연 보정(또는 `[` `]`)으로 맞춰요.

**다른 기기에서 곡을 바꿔도 반영이 느려요**
`/api/health`의 `mpris`가 `absent`이면 MPRIS 브리지가 연결되지 않은 거예요. 이때는 폴링만 사용해서 반영이 늦어져요. `python3`에 `gi`가 설치돼 있는지 확인하고 설치 명령을 다시 실행하세요. Spotify 데스크톱 앱이 켜져 있어야 해요.

**서비스가 응답하지 않아요**
`journalctl --user -u lp-turntable -e` 로 로그를 확인해요.

</details>

## 개발

```bash
npm install
npm test                                  # node --test test/*.test.js
LPV_CAPTURE=0 PORT=8799 node server/index.js   # 오디오 캡처 없이 다른 포트로 실행
```

| 환경 변수 | 설명 | 기본값 |
|---|---|---|
| `PORT` | 헬퍼 포트 | `8765` |
| `LPV_CAPTURE` | `0`이면 PipeWire 캡처를 끔 | 켜짐 |
| `LPV_MPRIS_SOCK` | MPRIS 소켓 경로 (헬퍼와 브리지 양쪽에 설정) | `$XDG_RUNTIME_DIR/lp-turntable/mpris.sock` |
| `LPV_MPRIS_NAME` | 브리지가 지켜볼 D-Bus 이름 | `org.mpris.MediaPlayer2.spotify` |
| `LPV_TARGET` | 캡처할 PipeWire 노드를 직접 지정 | 기본 출력의 모니터 |
| `LPV_CHROME_PROFILE` | 키오스크 Chrome 프로필 경로 | `~/.local/share/lp-turntable/chrome-profile` |
| `LPV_SPOTIFY_API` | Spotify API 주소 (테스트 전용) | `https://api.spotify.com` |
| `LPV_PACE_MS` | 분석 프레임을 보내기 전 지연(ms, 약 60fps로 고르게 전달하기 위한 값) | `50` |

**개인정보**: 로그인 토큰은 브라우저(Chrome 프로필)의 localStorage에만 저장돼요. 헬퍼는 요청을 전달만 하고 토큰을 로그에 남기지 않아요. 서버는 `127.0.0.1`에만 열려요.
