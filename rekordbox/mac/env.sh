# Shared settings for the macOS scripts (sourced, not run).
# REKORDBOX_APP / STEMMIXER_APP come from .env; defaults below.
envval() { (grep -E "^$1=" .env 2>/dev/null || true) | tail -1 | cut -d= -f2-; }
REKORDBOX_APP=$(envval REKORDBOX_APP)
REKORDBOX_APP=${REKORDBOX_APP:-/Applications/rekordbox 7/rekordbox.app}
# The modded copy. The original app is never changed: macOS checks its signature
# seal on every launch and reports a modified app as damaged.
STEMMIXER_APP=$(envval STEMMIXER_APP)
STEMMIXER_APP=${STEMMIXER_APP:-$HOME/Applications/rekordbox StemMixer.app}
SUPPORT_DIR="$HOME/Library/Application Support/StemMixer"
[ -x "$REKORDBOX_APP/Contents/MacOS/rekordbox" ] || { echo "rekordbox not found at $REKORDBOX_APP (set REKORDBOX_APP in .env)" >&2; exit 1; }
