#!/bin/bash
# Mac 창을 만드는 마이크로소프트 도구를 .mac-tools/에 받아 둠. build.sh가 부르고 Mac.targets가 씀.
# 관리자 비밀번호가 필요한 `sudo dotnet workload install macos` 대신 씀. Xcode 27.3과 짝이 맞는 판.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .mac-tools/ok ] && exit 0
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/tools"

get() { # 이름, 판, 놓을 곳, 확인용 값
  local file="$work/$1.nupkg" to="$work/tools/$3/$2"
  curl -sfL "https://api.nuget.org/v3-flatcontainer/$1/$2/$1.$2.nupkg" -o "$file"
  echo "$4  $file" | shasum -a 256 -c --status || { echo "$1: 받은 파일이 원래 것과 다릅니다."; exit 1; }
  mkdir -p "$to"
  bsdtar -xf "$file" -C "$to"
}
echo "Mac 창을 만드는 도구를 받습니다(약 60MB)."
mac=27.3.11109
jobs=()
get microsoft.macos.sdk.net11.0_27.3 $mac packs/Microsoft.macOS.Sdk.net11.0_27.3 e64fb0007203625a2cfb4209f137163b500db0f8c1ca333e8071552c031a4836 & jobs+=($!)
get microsoft.macos.ref.net11.0_27.3 $mac packs/Microsoft.macOS.Ref.net11.0_27.3 1f254e92c14e09690cb75430a6e8e33e506a3c0c4d0fdd77363b1a2f44be48eb & jobs+=($!)
get microsoft.macos.runtime.osx.net11.0_27.3 $mac packs/Microsoft.macOS.Runtime.osx.net11.0_27.3 28d9dbc41b565a411e2b68bbc45a15164dfed6641fc1960c80bf6ec7fba2f402 & jobs+=($!)
get microsoft.macos.runtime.osx-arm64.net11.0_27.3 $mac packs/Microsoft.macOS.Runtime.osx-arm64.net11.0_27.3 cb59caf55bee0cde6dc2d3cbc4cdfa1788fc9040dd2f244388f9876000551ea2 & jobs+=($!)
for job in "${jobs[@]}"; do wait "$job"; done

rm -rf .mac-tools
touch "$work/tools/ok"
mv "$work/tools" .mac-tools
