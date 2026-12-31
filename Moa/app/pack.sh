#!/bin/bash
# 모아.app으로 모아.pkg와 모아.dmg를 만듦. 사용: app/pack.sh [모아.app이 있는 폴더] (기본: 이 프로젝트의 바로 위 폴더)
set -euo pipefail
cd "$(dirname "$0")"
out="$(cd "${1:-../..}" && pwd)"
app="$out/모아.app"
codesign --verify --deep --strict "$app"
work="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/root" "$work/disk" "$work/text"
ditto "$app" "$work/root/모아.app"
version="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"

# ── pkg: 응용 프로그램 폴더에 넣음 ──
# 그냥 만들면 다른 곳에 있는 모아를 찾아 그것을 바꿔 버리므로, 늘 정한 곳에 넣게 함.
pkgbuild --analyze --root "$work/root" "$work/parts.plist" >/dev/null
plutil -replace 0.BundleIsRelocatable -bool NO "$work/parts.plist"
pkgbuild --root "$work/root" --component-plist "$work/parts.plist" --install-location /Applications --identifier local.moa.pkg --version "$version" "$work/moa.pkg" >/dev/null
cat > "$work/text/welcome.html" <<'T'
<meta charset="utf-8"><body style="font: 13px -apple-system"><p>대화, 파일, 바깥 연결을 하나로 모은 <b>모아</b>를 깝니다.</p><p>다 깔리면 응용 프로그램 폴더에서 <b>모아</b>를 두 번 눌러 여세요.</p></body>
T
cat > "$work/moa.xml" <<T
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>모아</title>
  <welcome file="welcome.html"/>
  <options customize="never" require-scripts="false" hostArchitectures="arm64"/>
  <domains enable_anywhere="false" enable_currentUserHome="false" enable_localSystem="true"/>
  <volume-check><allowed-os-versions><os-version min="15.0"/></allowed-os-versions></volume-check>
  <choices-outline><line choice="moa"/></choices-outline>
  <choice id="moa" title="모아"><pkg-ref id="local.moa.pkg"/></choice>
  <pkg-ref id="local.moa.pkg" version="$version">moa.pkg<must-close><app id="local.moa"/></must-close></pkg-ref>
</installer-gui-script>
T
productbuild --distribution "$work/moa.xml" --package-path "$work" --resources "$work/text" "$work/모아.pkg" >/dev/null

# ── dmg: 열어서 응용 프로그램 폴더로 끌어다 놓음 ──
mv "$work/root/모아.app" "$work/disk/"
ln -s /Applications "$work/disk/응용 프로그램"
hdiutil create -quiet -volname 모아 -srcfolder "$work/disk" -fs HFS+ -format ULFO "$work/모아.dmg"
hdiutil verify -quiet "$work/모아.dmg"

mv -f "$work/모아.pkg" "$work/모아.dmg" "$out/"
echo "만듦: $out/모아.pkg, $out/모아.dmg"
