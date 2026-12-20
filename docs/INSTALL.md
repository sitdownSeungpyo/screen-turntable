# 설치

<img src="screens/installer.png" alt="설치 마법사" width="640">

## 한 줄 설치

```bash
curl -fsSL https://raw.githubusercontent.com/sitdownSeungpyo/screen-turntable/main/scripts/get.sh | bash
```

`get.sh`는 릴리스 압축 파일(기본 `v0.0.1`)을 임시 폴더에 받아 풀고 설치 마법사를 실행해요. 끝나면 임시 폴더는 지워요.
sudo는 쓰지 않아요. 버전이나 옵션을 정하려면 `bash -s --` 뒤에 붙이세요.

```bash
curl -fsSL https://raw.githubusercontent.com/sitdownSeungpyo/screen-turntable/main/scripts/get.sh | bash -s -- --version v0.0.1
curl -fsSL https://raw.githubusercontent.com/sitdownSeungpyo/screen-turntable/main/scripts/get.sh | bash -s -- --version main --yes
```

## 저장소에서 설치

```bash
git clone https://github.com/sitdownSeungpyo/screen-turntable.git
cd screen-turntable
./install.sh
```

## 설치 마법사가 하는 일

1. **점검**: Linux, Node 20 이상, npm, PipeWire(`pw-record`), curl, Chrome/Chromium, python3-gi(선택), X11/Wayland, systemd 사용자 서비스.
   빠진 것이 있으면 설치 명령(예: `sudo snap install node --classic`)을 보여 주고, 실행할지 물어봐요. sudo 비밀번호는 내 터미널에서 직접 입력해요.
2. **설정**: 로그인할 때 자동 실행(기본 예), 설치 후 바로 실행(기본 예), 포트(기본 8765). ←/→ 또는 y/n, Enter.
3. **설치**: 새 파일을 `.staging`에 준비하고 `npm ci`까지 마친 뒤에 서비스를 잠깐 멈추고 교체해요. 그래서 준비 중에 실패하거나 Ctrl-C를 눌러도 기존 설치는 그대로예요. 교체가 시작된 뒤 누른 Ctrl-C는 서비스를 다시 켤 때까지 미뤄요.
4. **Spotify 앱 준비** 안내와 **요약**(주소, 서비스 명령, 제거 명령, 설치 기록).

각 단계의 출력은 `~/.cache/lp-turntable/install-<날짜>.log`에 남고, 실패한 단계는 로그 마지막 줄을 화면에 보여 줘요.

## 옵션

| 옵션 | 설명 |
|---|---|
| `-y`, `--yes` | 묻지 않고 기본값으로 설치 |
| `--no-autostart` | 로그인할 때 자동 실행하지 않음 |
| `--no-start` | 설치 후 바로 실행하지 않음 |
| `--port N` | 도우미 포트 (기본 8765) |
| `--prefix DIR` | 설치 폴더 (기본 `~/.local/share/lp-turntable`) |
| `--no-systemd` | 파일 복사와 npm 설치만 (서비스·바탕화면 항목·설정 파일 없음, 시험용) |
| `--dry-run` | 바꾸지 않고 할 일만 보여 줌 |
| `-h`, `--help` | 도움말 |

`get.sh`만의 옵션: `--version <태그|main>`. 나머지는 설치 마법사로 그대로 넘어가요.

터미널이 아닌 곳(파이프, CI)에서 실행하면 색과 애니메이션 없이 한 줄씩 출력하고 기본값으로 진행해요. `NO_COLOR=1`이면 색을 빼요.

## 설치되는 것

| 항목 | 위치 |
|---|---|
| 프로그램 | `~/.local/share/lp-turntable/` (`server`, `public`, `docs`, `scripts`, `node_modules`) |
| Chrome 프로필 (로그인 정보) | `~/.local/share/lp-turntable/chrome-profile/` (snap Chromium이면 `~/snap/chromium/common/lp-turntable-profile/`) |
| 설정 | `~/.config/lp-turntable/env` (`PORT`, `LPV_PREFIX`, `LPV_CHROME_PROFILE`) |
| 도우미 서비스 | `~/.config/systemd/user/lp-turntable.service` |
| MPRIS 브리지 서비스 (python3-gi가 있을 때) | `~/.config/systemd/user/lp-turntable-mpris.service` |
| 앱 메뉴 | `~/.local/share/applications/lp-turntable.desktop` ("LP 턴테이블") |
| 자동 실행 | `~/.config/autostart/lp-turntable-kiosk.desktop` |

`scripts/kiosk.sh`는 `google-chrome`, `google-chrome-stable`, `chromium`, `chromium-browser` 순서로 브라우저를 찾아요.
다른 브라우저 경로는 설정 파일에 `LPV_BROWSER=/경로`로 적을 수 있어요.

## Spotify 앱 준비

1. <https://developer.spotify.com/dashboard>에서 앱을 만들어요.
2. Redirect URI에 `http://127.0.0.1:8765/callback`을 그대로 넣어요. 포트를 바꿨다면 그 포트로 넣어요.
3. 사용할 API로 Web API를 고르고 저장해요.
4. 앱을 처음 켜면 Client ID를 붙여 넣는 화면이 나와요.

재생 제어에는 Spotify Premium이 필요해요. 개발 모드 앱은 최대 5명까지 쓸 수 있고, 다른 계정은 대시보드의 User Management에 추가해요.

## 업그레이드

설치 명령을 다시 실행하면 돼요. 포트, 설치 폴더, Chrome 프로필은 그대로 두고 프로그램 파일만 바꾼 뒤 서비스를 다시 켜요.
포트를 바꾸면 주소(origin)가 달라져서 앱에서 Client ID를 다시 넣고 로그인해야 해요.

## 제거

```bash
~/.local/share/lp-turntable/scripts/uninstall.sh            # 확인 후 제거, Chrome 프로필은 남김
~/.local/share/lp-turntable/scripts/uninstall.sh --purge    # Chrome 프로필과 설치 기록까지 삭제
~/.local/share/lp-turntable/scripts/uninstall.sh --dry-run  # 지울 것만 보기
```

터미널이 아닌 곳에서는 `--yes`를 붙여야 지워요.

## 관리

```bash
systemctl --user status lp-turntable          # 상태
systemctl --user restart lp-turntable         # 다시 시작 (설정 파일을 바꾼 뒤에도)
journalctl --user -u lp-turntable -e          # 로그
curl http://127.0.0.1:8765/api/health         # {"ok":true,"version":"0.0.1",...}
```
