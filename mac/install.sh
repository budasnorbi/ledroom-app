#!/bin/sh
# Makes "rekordbox StemMixer.app": a copy of rekordbox with StemMixer in place of
# its libcld.0.dylib, re-signed locally (ad hoc) with rekordbox's own entitlements.
# The original rekordbox.app is not touched and keeps updating normally; run this
# again after a rekordbox update. No sudo needed.
set -eu
cd "$(dirname "$0")/.."
. mac/env.sh
if pgrep -xq rekordbox; then echo "Close rekordbox first." >&2; exit 1; fi
[ -f build/mac/libcld.0.dylib ] || { echo "Run mac/build.sh first." >&2; exit 1; }
case "$STEMMIXER_APP" in *.app) ;; *) echo "STEMMIXER_APP must end in .app" >&2; exit 1 ;; esac
[ "$STEMMIXER_APP" != "$REKORDBOX_APP" ] || { echo "STEMMIXER_APP must differ from REKORDBOX_APP" >&2; exit 1; }

mkdir -p "$(dirname "$STEMMIXER_APP")" "$SUPPORT_DIR"
ini="$SUPPORT_DIR/StemMixer.ini"
[ -f "$ini" ] || cp StemMixer.ini "$ini"

# Sets key=value in [section] of the ini (replacing the key or a commented-out ";key=").
set_ini() {
  awk -v sec="[$1]" -v key="$2" -v val="$3" '
    function flush() { if (insec && !done) { print key "=" val; done = 1 } }
    /^\[/ { flush(); insec = ($0 == sec) }
    insec && !done && index($0, key "=") == 1 || insec && !done && index($0, ";" key "=") == 1 { print key "=" val; done = 1; next }
    { print }
    END { flush(); if (!done) { print sec; print key "=" val } }' "$ini" > "$ini.tmp" && mv "$ini.tmp" "$ini"
}
# Watch folder import settings from .env (only the keys that are set), as install.ps1 does.
i=1
while [ $i -le 9 ]; do
  dir=$(envval "WATCH_FOLDER_$i")
  [ -z "$dir" ] || set_ini Import "WatchFolder$i" "$dir"
  i=$((i + 1))
done
if grep -q '^IMPORT_PLAYLIST=' .env 2>/dev/null; then set_ini Import Playlist "$(envval IMPORT_PLAYLIST)"; fi

ent="$SUPPORT_DIR/entitlements.plist"
codesign -d --entitlements - --xml "$REKORDBOX_APP" > "$ent" 2>/dev/null
# Lets StemMixer patch two instructions at load time (the wider 2-deck mixer gap
# for the in-mixer stem knobs); without it the hardened runtime kills the process.
/usr/libexec/PlistBuddy -c "Add :com.apple.security.cs.disable-executable-page-protection bool true" "$ent" 2>/dev/null ||
  /usr/libexec/PlistBuddy -c "Set :com.apple.security.cs.disable-executable-page-protection true" "$ent"

rm -rf "$STEMMIXER_APP"
cp -cR "$REKORDBOX_APP" "$STEMMIXER_APP" 2>/dev/null || cp -R "$REKORDBOX_APP" "$STEMMIXER_APP"
# macOS's own xattr: a pip/Homebrew "xattr" earlier in PATH has no -r
/usr/bin/xattr -cr "$STEMMIXER_APP"
macos="$STEMMIXER_APP/Contents/MacOS"
cp build/mac/libcld.0.orig.dylib "$macos/libcld.0.orig.dylib"
cp build/mac/libcld.0.dylib "$macos/libcld.0.dylib"
# Only the outer bundle is re-signed; helpers and frameworks keep Pioneer's signatures.
codesign -f -s - --options runtime --entitlements "$ent" "$STEMMIXER_APP"
codesign --verify --strict "$STEMMIXER_APP"
echo "Installed: $STEMMIXER_APP"
echo "Settings: $SUPPORT_DIR/StemMixer.ini  Log: ~/Library/Logs/StemMixer.log"
