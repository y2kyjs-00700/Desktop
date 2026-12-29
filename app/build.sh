#!/bin/bash
# 모아.app을 만듦. 사용: app/build.sh [놓을 폴더] (기본: 이 프로젝트의 바로 위 폴더)
set -euo pipefail
cd "$(dirname "$0")/.."
out="$(cd "${1:-..}" && pwd)/모아.app"
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
# 이름으로 찾으면 한글이 풀어쓰기로 바뀌어 못 찾으므로, 그 파일을 쓰고 있는 프로그램이 있는지 봄.
if [ -n "$(lsof -t "$out/Contents/MacOS/Moa" 2>/dev/null)" ]; then echo "모아가 켜져 있습니다. 끝낸 다음 다시 만드세요."; exit 1; fi
app/tools.sh
work="$(cd "$(mktemp -d)" && pwd -P)" # 서명 도구는 /var가 아니라 /private/var로 적어야 알아봄
trap 'rm -rf "$work"' EXIT

dotnet build app/Moa.Mac.csproj -c Release --artifacts-path "$work" -v quiet
new="$(find "$work/bin" -maxdepth 4 -name Moa.app)"
codesign --verify --deep --strict "$new"
rm -rf "$out"
mv "$new" "$out"
echo "만듦: $out"
