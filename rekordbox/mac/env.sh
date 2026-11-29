# Shared settings for the macOS scripts (sourced, not run).
# REKORDBOX_APP / STEMMIXER_APP come from .env; defaults below.
# rekordbox/.env (optional, wins), then the ledroom-app root .env; scripts run from rekordbox/.
envval() {
  for f in .env ../.env; do
    v=$( (grep -E "^$1=" "$f" 2>/dev/null || true) | tail -1 | cut -d= -f2-)
    if [ -n "$v" ]; then printf '%s\n' "$v"; return; fi
  done
}
REKORDBOX_APP=$(envval REKORDBOX_APP)
REKORDBOX_APP=${REKORDBOX_APP:-/Applications/rekordbox 7/rekordbox.app}
# The modded copy. The original app is never changed: macOS checks its signature
# seal on every launch and reports a modified app as damaged.
STEMMIXER_APP=$(envval STEMMIXER_APP)
STEMMIXER_APP=${STEMMIXER_APP:-$HOME/Applications/rekordbox StemMixer.app}
SUPPORT_DIR="$HOME/Library/Application Support/StemMixer"
[ -x "$REKORDBOX_APP/Contents/MacOS/rekordbox" ] || { echo "rekordbox not found at $REKORDBOX_APP (set REKORDBOX_APP in .env)" >&2; exit 1; }
