#!/bin/sh
# Deletes the StemMixer copy of rekordbox. The original app, StemMixer.ini and the log stay.
set -eu
cd "$(dirname "$0")/.."
. mac/env.sh
if pgrep -xq rekordbox; then echo "Close rekordbox first." >&2; exit 1; fi
case "$STEMMIXER_APP" in *.app) ;; *) echo "STEMMIXER_APP must end in .app" >&2; exit 1 ;; esac
[ "$STEMMIXER_APP" != "$REKORDBOX_APP" ] || { echo "STEMMIXER_APP must differ from REKORDBOX_APP" >&2; exit 1; }
[ -x "$STEMMIXER_APP/Contents/MacOS/libcld.0.orig.dylib" ] || [ -f "$STEMMIXER_APP/Contents/MacOS/libcld.0.orig.dylib" ] ||
  { echo "$STEMMIXER_APP is not a StemMixer copy; not deleting it." >&2; exit 1; }
rm -rf "$STEMMIXER_APP"
echo "Removed $STEMMIXER_APP."
