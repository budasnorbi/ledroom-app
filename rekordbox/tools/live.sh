#!/bin/sh
# Live-test steps on macOS against the StemMixer copy of rekordbox (mac
# counterpart of tools/live.ps1; STEMMIXER_APP / REKORDBOX_APP in .env, defaults
# in mac/env.sh). Every step writes work/live/<step>-<time>/result.txt.
#
#   sh tools/live.sh deploy   # quit the copy, build (no warnings), install, hash check
#   sh tools/live.sh start    # launch the copy, wait for StemMixer's startup lines (+ replay socket)
#   sh tools/live.sh gate     # log gate: required lines present, no disabled/failed/unexpected
#   sh tools/live.sh stop     # ask rekordbox to quit (never kills it)
#   sh tools/live.sh cycle    # deploy + start + gate
#
# The original rekordbox.app is never started or changed here.
set -u
cd "$(dirname "$0")/.."
. mac/env.sh
step=${1:-}
log=${STEMMIXER_LOG:-$HOME/Library/Logs/StemMixer.log}
ini="$SUPPORT_DIR/StemMixer.ini"
app_name=$(basename "$STEMMIXER_APP" .app)
out="work/live/$step-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$out"

result() {  # result <0|1> <message>: 0 = PASS
  if [ "$1" -eq 0 ]; then echo "PASS $step: $2" | tee -a "$out/result.txt"; else echo "FAIL $step: $2" | tee -a "$out/result.txt"; fi
  return "$1"
}

# Both apps run a process named "rekordbox"; tell them apart by executable path.
copy_exe="$STEMMIXER_APP/Contents/MacOS/rekordbox"
running() { pgrep -xq rekordbox; }                         # any rekordbox (only one can run at a time)
copy_running() { pgrep -f -- "^$copy_exe( |$)" > /dev/null; }  # the copy itself, not its rekordboxAgent helpers
other_running() { running && ! copy_running; }            # the original rekordbox.app (or another copy)

# The newest StemMixer session in the log (it appends across runs).
session() { awk '/StemMixer loaded/ { buf = "" } { buf = buf $0 "\n" } END { printf "%s", buf }' "$log" 2>/dev/null; }

do_stop() {
  if ! copy_running; then
    if other_running; then result 0 "the StemMixer copy is not running (the original rekordbox.app is, left alone)"
    else result 0 "rekordbox not running"; fi
    return
  fi
  # quit the copy by name; the original app (same bundle id) is not asked
  osascript -e "quit app \"$app_name\"" >/dev/null 2>&1
  i=0
  while copy_running && [ $i -lt 60 ]; do sleep 1; i=$((i + 1)); done
  if copy_running; then result 1 "the StemMixer copy still runs after 60 s (a dialog open?); not killing it"; else result 0 "rekordbox quit"; fi
}

do_deploy() {
  if copy_running; then do_stop || return 1; fi
  if other_running; then result 1 "the original rekordbox.app is running; quit it first (install.sh needs every rekordbox closed)"; return 1; fi
  sh mac/build.sh > "$out/build.txt" 2>&1 || { result 1 "build failed (see $out/build.txt)"; return 1; }
  if grep -q "warning:" "$out/build.txt"; then result 1 "build has warnings (see $out/build.txt)"; return 1; fi
  sh mac/install.sh > "$out/install.txt" 2>&1 || { result 1 "install failed (see $out/install.txt)"; return 1; }
  a=$(shasum -a 256 < build/mac/libcld.0.dylib | cut -d' ' -f1)
  b=$(shasum -a 256 < "$STEMMIXER_APP/Contents/MacOS/libcld.0.dylib" | cut -d' ' -f1)
  [ "$a" = "$b" ] || { result 1 "installed dylib differs from the build"; return 1; }
  result 0 "built and installed ($a)"
}

do_start() {
  if copy_running; then result 1 "the StemMixer copy is already running; run stop first"; return 1; fi
  if other_running; then result 1 "the original rekordbox.app is running; quit it first (one rekordbox at a time)"; return 1; fi
  start_lines=$(wc -l < "$log" 2>/dev/null || echo 0)
  open -a "$STEMMIXER_APP"
  # done = StemMixer found the main window and built its panel
  i=0
  while [ $i -lt 240 ]; do
    tail -n +$((start_lines + 1)) "$log" 2>/dev/null | grep -q "panel ready" && break
    sleep 2; i=$((i + 2))
  done
  tail -n +$((start_lines + 1)) "$log" > "$out/StemMixer.log" 2>/dev/null
  grep -q "StemMixer loaded" "$out/StemMixer.log" || { result 1 "no StemMixer startup line: the dylib did not load"; return 1; }
  grep -q "panel ready" "$out/StemMixer.log" || { result 1 "StemMixer never saw the main window within 240 s (see $out/StemMixer.log)"; return 1; }
  # with [Midi] Replay=1 the tools need the socket and the controller connected
  if grep -Eq '^[[:space:]]*Replay[[:space:]]*=[[:space:]]*1' "$ini" 2>/dev/null; then
    i=0
    while [ $i -lt 60 ] && ! tail -n +$((start_lines + 1)) "$log" | grep -q "' connected (pad + jog control active)"; do sleep 2; i=$((i + 2)); done
    tail -n +$((start_lines + 1)) "$log" > "$out/StemMixer.log"
    grep -q "MIDI replay: socket ready" "$out/StemMixer.log" || { result 1 "Replay=1 but no 'MIDI replay: socket ready' line"; return 1; }
    grep -q "connected (pad + jog control active)" "$out/StemMixer.log" ||
      { result 1 "the controller was not connected within 60 s (replay drops messages until it is)"; return 1; }
  fi
  result 0 "rekordbox running, StemMixer up"
}

do_gate() {
  [ -f "$log" ] || { result 1 "no StemMixer.log"; return 1; }
  session > "$out/StemMixer.log"
  missing=""
  for re in 'StemMixer loaded, parts' 'hooks installed' 'MIDI output hooks' 'deck state: writer thread running' \
            'rekordbox main window up, [0-9]+ deck players' 'layout has [0-9]+ decks' 'panel ready'; do
    grep -Eq "$re" "$out/StemMixer.log" || missing="$missing[$re] "
  done
  bad=$(grep -Ei 'disabled|failed|unexpected' "$out/StemMixer.log" | tr '\n' '|')
  if [ -n "$missing" ] || [ -n "$bad" ]; then result 1 "missing: $missing bad lines: $bad"; return 1; fi
  result 0 "all startup lines present, no disabled/failed/unexpected"
}

case "$step" in
  deploy) do_deploy ;;
  start) do_start ;;
  gate) do_gate ;;
  stop) do_stop ;;
  cycle) do_deploy && do_start && do_gate ;;
  *) echo "usage: sh tools/live.sh deploy|start|gate|stop|cycle" >&2; exit 2 ;;
esac
