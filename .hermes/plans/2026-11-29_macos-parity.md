# macOS parity: replay testing, deck state, Node reader, update popup

For a Claude Code session **on the MacBook** (Apple Silicon), executed by Claude
directly, not by the Crush loop. Written 2026-11-29 on Windows after the
multi-version work; this file is the hand-over, because the Windows session's
memory does not travel with the repo.

## Context for a fresh session (read first)

- Read `AGENTS.md` (Evidence rules, Patching rules, Git) and the macOS section of
  `README.md`. AGENTS.md is Windows-centric; where it says PE/winmm/offsets.h,
  the Mac equivalents are below.
- **Branch:** `multi-version` (the user pushes it from Windows, then
  `git fetch && git switch multi-version` here). It contains `merge-reader`; not
  merged to `main` yet. Commit per task, explicit paths, never push.
- **The user:** preps and practises on Windows, **plays live with this MacBook**
  (DDJ-FLX4, also an XDJ-RX3). Never leave the Mac setup broken: work only in the
  StemMixer copy of rekordbox, keep the original `rekordbox.app` untouched, and
  finish every task with a working install. Runs **3-stem mode only** (VOCAL /
  INST / DRUMS): BASS / 4-stem needs no work or tests.
- **How the Mac build differs from Windows:** `mac/stemmixer.mm` is a stand-in for
  rekordbox's bundled `libcld.0.dylib` (re-exports the original); `mac/install.sh`
  makes `~/Applications/rekordbox StemMixer.app`, an ad-hoc re-signed copy. The
  Mac binary keeps its **symbol table**, so functions/vtables are looked up by
  mangled name at load (no RVA tables, no multi-version work needed: a renamed
  symbol logs and disables). Log `~/Library/Logs/StemMixer.log` (or
  `$STEMMIXER_LOG`), ini `~/Library/Application Support/StemMixer/StemMixer.ini`.
- **What Windows has that the Mac lacks** (this plan): the MIDI replay channel
  incl. the `C ` controller path, the deck-state publisher (`src/deckstate.h`),
  the Node reader, the live test tools (`live_check.py`, `stem_check.py`,
  `live.ps1`), the update-popup block. Mac already has: stem levels, floating
  panel, MIDI pads + jog, pad LEDs, IN/OUT tap rule, watch folders, in-mixer
  knobs. Not ported: STEM waveform scaling (out of scope here, ask the user).
- **Untested on Mac:** commit `1045665` changed the jog fraction handling in
  `mac/stemmixer.mm` (reset on a new hold, epsilon on truncation); it was not
  built on Windows. M1 builds and checks it.
- **Rules that still hold:** evidence for every field offset (quote the arm64
  disassembly with symbol + offset, e.g. `__ZN6rbxfrm...+0x24: ldr d0, [x19, #0x138]`);
  two clues per value (symbol name is one, disassembly/RTTI/live behaviour
  another); the running rekordbox is **read-only** - no lldb attach, no
  `task_for_pid`, no memory writes (macOS blocks most of it anyway). Field
  offsets may differ from Windows (clang/Itanium vs MSVC layout): re-derive,
  never copy the Windows numbers. `check_offsets.py` / `sigport.py` /
  `check_evidence.py` are PE-only; Mac evidence is quoted in commits but checked
  by hand (or extend a tool, M8).

## Tools on the Mac

- Xcode command line tools (`xcode-select --install`): clang, `otool -tV`,
  `nm -m`, `codesign`, `install_name_tool`.
- Python 3 with `capstone lief numpy pyrekordbox` (`pip3 install ...`).
  capstone does arm64 (`CS_ARCH_ARM64`), LIEF reads Mach-O (sections, symbols,
  `LC_FUNCTION_STARTS`).
- Ghidra (optional, needs a JDK 21): import only the arm64 slice of
  `rekordbox.app/Contents/MacOS/rekordbox`; symbols make it far easier than on
  Windows. One project per rekordbox version, read-only use.
- Node.js (for M4) with Xcode tools for node-gyp.

## Tasks

### M0 Set up and record the baseline
- [x] done (2026-11-29): rekordbox 7.2.20.0354, universal binary (x86_64 + arm64),
  macOS 15.7.4 (24G517), DDJ-FLX4 on USB. System Python is externally managed
  (PEP 668): analysis deps live in `work/venv` (`python3 -m venv work/venv`,
  `work/venv/bin/pip install capstone lief numpy`). `.env` here has no Mac keys;
  `mac/env.sh` defaults are right for this machine.
Pull `multi-version`; `.env` with `REKORDBOX_APP` / `STEMMIXER_APP` (see
`mac/env.sh`). Write under this task: rekordbox version
(`defaults read "<app>/Contents/Info" CFBundleShortVersionString`), `file` of the
binary (arm64 / universal), macOS version, which controller is plugged in.

### M1 Build, install, check the jog change
- [x] done (2026-11-29): builds clean (also with `-Wall -Wextra`), startup log has
  no disabled/failed/unexpected. Through M2's controller path at
  `JogSensitivity=0.1`: hold VOCAL + 100 x `B0 21 3F` -> `deck 1: VOCAL level 118
  after jog`, then hold + 100 x `B0 21 41` -> `level 128` (exactly 10 each way).
  Added that log line (on release after a jog).
`mac/build.sh`, close rekordbox, `mac/install.sh`, start the StemMixer copy,
check the log: no "disabled"/"unexpected"/"failed" lines. Have the user (or M3's
tool, once it exists) turn a stem down with pad + 100 jog ticks at
`JogSensitivity=0.1`: the level must move exactly 10 steps, and a fade in the
other direction right after must also move exactly 10. Commit only fixes.

### M2 MIDI replay channel (`[Midi] Replay=1`)
- [x] done (2026-11-29): `MidiReplayThread`/`ReplayOne` in `mac/stemmixer.mm`;
  `g_midiFwdMx` now wraps the controller port's FilterEvents too. Live:
  `C 97 10 7F`/`00` -> `deck 1: VOCAL killed by pad tap` (and back on), `B6 40 01`
  (browse) + `96 46 7F`/`00` -> `deck 1: track loaded, stem levels reset`. Socket
  is `srw-------`. Test it with `nc -U ".../midi.sock"`.
Same line protocol as Windows (`src/stemmixer.cpp` `MidiReplayThread`): one
message per line in hex; `B0 13 7F` goes straight to rekordbox's input, `C 97 10
7F` goes through `HandleMidi` first (what StemMixer swallows never reaches
rekordbox). Transport: a Unix domain socket
`~/Library/Application Support/StemMixer/midi.sock`, mode 0600, only while
`Replay=1`. Injection: the dylib already hooks `MIDIInputPortCreateWithProtocol`
and wraps rekordbox's receive block (`HookPortCreate`, `g_portMx`, around line 720); build a
one-packet `MIDIEventList` (MIDI 1.0 UMP word `0x2g ss dd vv`) for the
controller's source and call rekordbox's original block with it, under the same
mutex the CoreMIDI thread path takes. Nothing replays before rekordbox has
connected the controller. Log `MIDI replay: socket ready` / per-client counts
like Windows.
Check: a tiny script sends `C 97 10 7F` / `C 97 10 00`: deck 1 VOCAL is killed
(log + panel), then a plain `96 46 7F`/`96 46 00` (FLX4 Load deck 1) loads the
browser's selected track.

### M3 Deck-state publisher (POSIX shared memory)
- [x] done (2026-11-29), commits da74738 (shm, flock, seqlock, stems, deckCount),
  then one per value group with the arm64 evidence in the message: transport
  (position/BPM/ratio/playing from DjSyncMasterBehavior via DjPlayerUnit+0x2d8),
  contentId (UiPlayer+0x580 via MainComponent -> UiManager), mixer (DjMixerUnit's
  own getters via DjUnitAudioGraph's mixer 0). cfx invalid (as on Windows);
  decks 3/4 not tried (2-deck layout). `deckstate.h`: `seq` is `int32_t` off
  Windows (`long` = 8 bytes on macOS); Windows unchanged.
  **Windows finding (confirmed and fixed 2026-11-29 on Windows):** Windows read contentId from
  `PlayHistoryManager+0x2c`; on the Mac the same field is zeroed by
  `PlayHistoryManager::timerCallback` once the track has played for
  `SettingIF::getCurrentPlayedTime()` (the play-history count-down), so on
  Windows contentId probably goes invalid mid-track. The Mac reads
  `UiPlayer+0x580` (set with it in eventLoadFile, cleared only by
  unloadSongFile). Windows live: id invalid 60 s into playback; now reads
  `kUiPlayerContentId` (UiPlayer sub +0x170 = complete +0x560, both builds),
  stayed valid to the track's end (158 s).
Same block as Windows (`src/deckstate.h`, include it unchanged; layout version
1), published with `shm_open("/StemMixerDeckState", O_CREAT|O_RDWR, 0600)` +
`ftruncate(4096)` + `mmap`, a 5 ms writer thread, the same seqlock, and **one
writer** (Windows needed a writer mutex because a second rekordbox instance zeroed
the block: use `flock` on `~/Library/Application Support/StemMixer/deckstate.lock`;
an existing segment kept alive by a reader is not zeroed, only `seq` made even).
Fields, each with Mac evidence (re-derive, do not copy Windows offsets): playhead
seconds, BPM, tempo ratio, playing flag, content ID, fader, trim, EQ hi/mid/low,
crossfader, deck count, StemMixer's own stem levels. Start from the Windows
notes in `src/offsets/rb_7_2_20.h` for *which* class/method holds each value,
then find that method by symbol in the Mac binary and quote its load/store. A
value without evidence stays invalid (its `kDsValid*` bit clear) - never guess.
Check: `py tools/deckstate.py` (after M5) shows sane values for a loaded,
playing deck.

### M4 Node reader on macOS
- [x] done (2026-11-29, commit e151c28, checked on macOS). Windows addon rebuilt
  with node-gyp on 2026-11-29: builds (only Node's own v8-internal.h C4018).
`node/rekordbox-reader.cpp` maps the block with `OpenFileMappingW`; add the POSIX
path (`shm_open` read-only + `mmap`) behind `#ifdef __APPLE__`, `binding.gyp`
conditions for mac, same seqlock copy and `PayloadEqual`. `node/test.js` must run
unchanged. (`legacy/6.6/reader-dylib` is the old Mac reader, reference only.)
Check: `node node/test.js` prints changing values while a deck plays.

### M5 Live test tools on macOS
- [x] done (2026-11-29, commit 28be25e): `tools/replay.py` (shared MIDI helpers +
  pipe/socket), `tools/live.sh`, live_check / stem_check on macOS. Run them with
  `work/venv/bin/python` (pyrekordbox). Live: live.sh cycle PASS, live_check 20/0,
  stem_check 53/0 (BASS skipped, 3-stem mode).
- `tools/deckstate.py`: POSIX shm via ctypes `shm_open` + `mmap` on macOS.
- Replay transport in `tools/memrec.py` `PipeMover` (and `stem_check.py`): Unix
  socket on macOS, named pipe on Windows.
- `tools/live.sh` (mac counterpart of `live.ps1`): `deploy` (close, build, install),
  `start` (`open -a "<STEMMIXER_APP>"`, wait for the log's startup lines), `gate`
  (required lines, no disabled/failed/unexpected), `stop` (`osascript -e 'quit app
  "<name>"'`, never kill).
- `stem_check.py`: no `mem.py` on macOS (no foreign-process reads), so the live
  gain check becomes: published level + StemMixer's own log line of the
  `setPartIsoValue` call it made (add one if missing). Say so in its output.
Check: `live_check.py` and `stem_check.py` pass against the StemMixer copy with the
FLX4 plugged in (no BASS: 3-stem mode).

### M6 Update popup on macOS (evidence first)
- [x] done (2026-11-29). Findings: no Sparkle (no `SUFeedURL`, no
  Sparkle.framework); the bundle ships `Contents/MacOS/Upmgr rekordbox.app`, the
  same update manager as Windows. `launchUpmgr(juce::String const&)` (0x100d51bf0)
  has exactly two callers (every `bl` in __text): `MainAppWindow::onUiInitialized()+0x1d4`
  (0x10235c51c) with "-ua" (0x105016373), skipped only under a debugger, and
  `MainComponent::perform` (0x10097a4a0) with "-u" (0x104fc088b, the menu).
  `InstallUpdateBlock` finds the `bl launchUpmgr` in onUiInitialized whose x1 is
  the "-ua" string and NOPs it. A/B with the StemMixer copy: BlockAutoCheck=0 ->
  `Upmgr rekordbox -ua` started ~40 s after launch (exited by itself, no newer
  version today); =1 -> log "blocked (... onUiInitialized+0x1d4)", no Upmgr in
  90 s, gate green. Manual "-u" from the menu not tried.
Find how the Mac rekordbox checks for updates before deciding anything: an
`Upmgr`-like helper in the bundle (`ls Contents/MacOS Contents/Helpers`),
Sparkle (`SUFeedURL` in Info.plist, `Sparkle.framework`), or in-app code (symbols
with `update`/`Upmgr`/`version` in `nm -m`, strings). Write the findings and the
evidence under this task. Then, if the StemMixer copy shows the popup, block the
automatic check the same way as Windows: ini `[Update] BlockAutoCheck=1`
(default), one verified patch or hook of the *automatic* start only, log line
`update check: automatic ... blocked`. Remember the original `rekordbox.app`
keeps updating normally by design (install.sh); only the copy is affected.
Check: A/B like `work/upmgr_ab.ps1` - with 0 the check/popup starts, with 1 it does not.

### M7 Docs
- [x] done (2026-11-29): README macOS section (update block, deck state, replay,
  live tests; corrected "never code"), Node section (mac shm + master.db path),
  AGENTS.md "macOS (mac/)" section + tools table (live.sh, replay.py, rbmac.py),
  StemMixer.ini [Update]/[Midi] Replay comments. `tools/rbmac.py` replaces the
  scratch helpers used for the evidence (dis / callers / sym).
README macOS section (replay, deck state, Node on mac, update block), AGENTS.md
(Mac tools, live.sh, evidence on Mac), StemMixer.ini comments.

### M8 Optional: Mach-O support in the evidence checker
- [x] done (2026-11-29, user asked for it): `tools/evidence_mac.py` +
  `check_evidence.py` wiring; `rbmac.load()` caches mangled + demangled names.
  On the Mac `check_evidence.py` over main..HEAD exits 0: the Mac commits' 27
  claims OK, Windows claims SKIP (no exe here). Negative test: wrong register /
  offset / mnemonic / symbol offset / branch target / relative offset all BAD.
Only if the user wants it: `tools/check_evidence.py` reading a Mach-O arm64 binary
(LIEF + capstone ARM64) so Mac commit quotes are checked like Windows ones.

## Out of scope

BASS / 4-stem mode; STEM waveform scaling on Mac (ask first); anything that
modifies the original `rekordbox.app`.
