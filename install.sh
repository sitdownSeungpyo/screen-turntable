#!/usr/bin/env bash
# LP 턴테이블 설치 (저장소에서 실행할 때). 실제 마법사는 scripts/install.sh, 옵션은 ./install.sh --help
exec bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/scripts/install.sh" "$@"
