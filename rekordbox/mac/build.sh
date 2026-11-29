#!/bin/sh
# Builds build/mac/libcld.0.dylib: StemMixer as a stand-in for rekordbox's bundled
# libcld.0.dylib. It re-exports the original (shipped next to it as
# libcld.0.orig.dylib), so rekordbox still gets every libcld function.
# Needs the Xcode command line tools. Settings: REKORDBOX_APP in ../.env.
set -eu
cd "$(dirname "$0")/.."
. mac/env.sh
out=build/mac
mkdir -p "$out"

orig="$REKORDBOX_APP/Contents/MacOS/libcld.0.dylib"
if otool -L "$orig" | grep -q libcld.0.orig.dylib; then
  echo "$orig is StemMixer, not rekordbox's original; reinstall rekordbox." >&2
  exit 1
fi
cp "$orig" "$out/libcld.0.orig.dylib"
chmod u+w "$out/libcld.0.orig.dylib"
install_name_tool -id @executable_path/libcld.0.orig.dylib "$out/libcld.0.orig.dylib" 2>/dev/null
codesign -f -s - "$out/libcld.0.orig.dylib"

clang++ -std=c++17 -O2 -fobjc-arc -arch arm64 -arch x86_64 -mmacosx-version-min=12.0 -dynamiclib \
  -install_name @executable_path/libcld.0.dylib \
  -Wl,-reexport_library,"$out/libcld.0.orig.dylib" \
  -framework Cocoa -framework CoreMIDI -framework Security -o "$out/libcld.0.dylib" mac/stemmixer.mm
codesign -f -s - "$out/libcld.0.dylib"
echo "built $out/libcld.0.dylib"
