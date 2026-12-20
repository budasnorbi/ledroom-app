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
if grep -q '^IMPORT_PLAYLIST=' .env ../.env 2>/dev/null; then set_ini Import Playlist "$(envval IMPORT_PLAYLIST)"; fi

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
if [ -f build/mac/libcld.0.orig.dylib ]; then
  cp build/mac/libcld.0.orig.dylib "$macos/libcld.0.orig.dylib"
else
  # LEDroom's StemMixer kit ships without Pioneer's library: take it from this rekordbox
  # (what mac/build.sh does; install_name_tool needs Apple's command line tools)
  command -v install_name_tool >/dev/null && xcrun --find install_name_tool >/dev/null 2>&1 ||
    { rm -rf "$STEMMIXER_APP"; echo "Install Apple's command line tools first: xcode-select --install" >&2; exit 1; }
  cp "$REKORDBOX_APP/Contents/MacOS/libcld.0.dylib" "$macos/libcld.0.orig.dylib"
  chmod u+w "$macos/libcld.0.orig.dylib"
  install_name_tool -id @executable_path/libcld.0.orig.dylib "$macos/libcld.0.orig.dylib" 2>/dev/null
  codesign -f -s - "$macos/libcld.0.orig.dylib"
fi
cp build/mac/libcld.0.dylib "$macos/libcld.0.dylib"
# Only the outer bundle is re-signed; helpers and frameworks keep Pioneer's signatures.
# With the local identity (mac/make-signing-cert.sh, once) the copy keeps one code
# identity across reinstalls, so macOS keeps its microphone / camera permission.
# Its designated requirement accepts Pioneer's original signature OR this
# certificate: the copy shares rekordbox's bundle ID, so the one permission entry
# then fits both apps and switching between them does not ask again either.
ident=$(envval MAC_SIGN_IDENTITY)
ident=${ident:-StemMixer Local Signing}
leaf=$(security find-certificate -c "$ident" -Z 2>/dev/null | awk '/SHA-1/ {print $NF}')
if [ -n "$leaf" ]; then
  bundle_id=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$STEMMIXER_APP/Contents/Info.plist")
  orig_req=$(codesign -d -r- "$REKORDBOX_APP" 2>&1 | sed -n 's/^designated => //p')
  [ -n "$orig_req" ] || { echo "cannot read rekordbox's designated requirement" >&2; exit 1; }
  req="designated => ($orig_req) or (identifier \"$bundle_id\" and certificate leaf = H\"$leaf\")"
  codesign -f -s "$ident" --options runtime --entitlements "$ent" -r="$req" "$STEMMIXER_APP"
else
  echo "No \"$ident\" signing identity: signing ad hoc. macOS will ask for the microphone" >&2
  echo "permission again after every install; run mac/make-signing-cert.sh once to fix that." >&2
  codesign -f -s - --options runtime --entitlements "$ent" "$STEMMIXER_APP"
fi
codesign --verify --strict "$STEMMIXER_APP"
echo "Installed: $STEMMIXER_APP"
echo "Settings: $SUPPORT_DIR/StemMixer.ini  Log: ~/Library/Logs/StemMixer.log"
