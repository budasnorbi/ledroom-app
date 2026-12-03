# AGENTS.md

This project lives in the `rekordbox/` folder of the ledroom-app repo (merged
2026-11-29 with `git subtree`; history kept). "Repo root" below means
`rekordbox/`: run every tool, build and script from there. ledroom-app uses
`node/` as its `rekordbox-reader` workspace package.

StemMixer: per-stem volume faders (VOCAL/INST/BASS/DRUMS) for rekordbox 7.2.19
and 7.2.20 on Windows x64. A proxy `version.dll` placed next to the (unmodified,
code-signed) `rekordbox.exe`; it inline-hooks, vtable-hooks, IAT-hooks and
byte-patches the running process. All addresses are RVAs for an exact exe
build: one offset table per build, picked at load (unknown build = inactive).

User-facing behavior and the reverse-engineered address table are documented in
`README.md`; every RVA and expected-byte pattern lives in
`src/offsets/rb_<version>.h`, the field list in `src/offsets.h`. This
file covers what those don't: build/install mechanics, implicit conventions in
`src/stemmixer.cpp`, and the analysis tooling.

## Commands

```
src\build.bat              # builds build\version.dll (MSVC 2022 x64, cl /O2 /MT /std:c++17 /W4)
powershell .\install.ps1   # copies version.dll + StemMixer.ini into REKORDBOX_DIR; needs rekordbox closed
powershell .\uninstall.ps1 # removes them
```

- Machine-specific paths come from the ledroom-app root `.env` (copy the root
  `.env.sample`, StemMixer section; it is gitignored; a `rekordbox/.env` would win):
  `REKORDBOX_DIR`, `RB_EXE`, `VCVARS64`, `WATCH_FOLDER_1..9`, `IMPORT_PLAYLIST`.
  `install.ps1` writes the watch folders into the *installed* ini via
  `Set-IniValue` in `env.ps1`.
- There is no test suite, linter or CI. Verification is manual against a live
  rekordbox: check `%LOCALAPPDATA%\StemMixer.log`, drive the UI with
  `tools/ui.py`/`tools/rclick.py`, measure audio with `tools/rms.py`
  (loopback dBFS). `tools/gains.py` prints live per-deck, per-part gains.
- Python tools need: `pefile numpy capstone pillow soundcard` (plus `pywin32`-free
  ctypes). Run them **from the repo root**: they do `sys.path.insert(0, 'tools')`
  and write the xref cache to the relative path `work/riprefs_<exesize>.pkl`.
- Log and ini locations are fixed at runtime: ini = next to the DLL (i.e. next to
  `rekordbox.exe`), log = `%LOCALAPPDATA%\StemMixer.log`.

## Layout

- `src/stemmixer.cpp` — the entire DLL, one translation unit, everything in an
  anonymous namespace, organized by `// ---- section ----` banners: memory
  access, hooks, STEM waveform, watch folders, UI, in-mixer stem knobs, MIDI.
- `src/offsets/rb_<version>.h` — one header per rekordbox build (`rb_7_2_19.h`,
  `rb_7_2_20.h`): `namespace v<version>` with `kVersionName`, `kBuildStamp`
  (PE `TimeDateStamp`), `kImageSize` (`SizeOfImage`), `namespace rb` (RVAs +
  expected bytes, RE notes next to each value) and `namespace juce_layout`
  (JUCE 8.0.8 `juce::Component` field offsets). The only place addresses belong.
- `src/offsets.h` — `RB_FIELDS(X)`: every value the cpp reads, once, with its
  kind (`U32`/`I32`/`BYTES`/`STR`); builds `OffsetTable`, one `kTable_<v>` per
  header and `kTables`. A header missing a field does not compile; a `U32`
  not ported for a build is written `kAbsent` (`src/offsets/common.h`).
- `tools/` — analysis scripts (see below). `work/` — gitignored scratch
  (disassembly dumps, pkl caches, one-off probe scripts, draft `.cpp` excerpts
  that later went into `stemmixer.cpp`). `build/` — build output, gitignored.
- `node/` — the rekordbox-reader Node package (`trackChanges`, `getSongByID`);
  `trackChanges` reads the deck-state block StemMixer publishes in
  `Local\StemMixerDeckState` (`src/deckstate.h`); the bundled `reader.dll`
  (6.6.x pointer chains) is gone.
- `hotcues/` — Python tools (pyrekordbox): hot cue snapshot/restore, phrase and
  AI cue analysis. Their library data (backups, models, predictions, genres)
  stays out of git via the root `.gitignore`.
- `ext-parser/` — small ESM Node parser for rekordbox phrase/extension data.
- `legacy/6.6/` — the old rekordbox 6.6.x reader (`reader-dll`, `reader-dylib`,
  `node-addon-mac`, `readme.md`), kept for reference, not built; its Cheat Engine
  pointer chains are 6.6.x-only, not covered by `offsets.h`/`check_offsets.py`.

## Architecture

`DllMain` (last lines of `stemmixer.cpp`) is the whole startup: it is inert
unless the host exe is `rekordbox.exe` (`IsRekordbox()`), loads the ini, then
`InstallHooks()`; only if that succeeds it spawns `UiThread`, which waits for
rekordbox's main window, installs the waveform refresh + watch folders, builds
the floating panel and strip windows, and runs the message loop.

Threads and who touches what:

- **Loader thread** installs *all* patches before any other thread exists —
  patching is not atomic, so this is the only safe place to patch. Never move
  patching into `UiThread`.
- **rekordbox threads** call the vtable/inline hooks (`HookSetIso`,
  `HookSetMute`, `HookCreateDeckPlayer`); they only mirror state and
  `PostMessage(WM_APP_SYNC)`, never touch HWNDs.
- **`UiThread`** owns the panel (`StemMixerPanel`) and the in-mixer knob
  overlays (`StemMixerStrip`); a 250 ms timer polls track changes, deck count,
  MIDI learn, and `ReapplyLevels` (a deliberate ~1 s safety net against silent
  rekordbox resets — don't remove it).
- **rekordbox's message thread** runs `OwnerProc` (a `GWLP_WNDPROC` subclass of
  the main window, never unsubclassed) handling the registered messages
  `StemMixerWatchImport` and `StemMixerWaveformRepaint`. Anything touching the
  SQLite DB (`QueryFirstInt`, playlist lookup) or calling the importer
  (`CallImport`) **must** run there — that is why watch folders and waveform
  repaints hop through posted messages instead of doing work inline.
- **WaveThread** recomputes/scales stem waveform tiles off-thread, protected
  only by SEH and rekordbox's own spinlocks; repaint requests go back to the
  message thread.
- **WatchThread** polls folders, then busy-waits (≤2 min) for the message
  thread to finish the import.
- **winmm MIDI thread** runs `MidiInProcHook` → `HandleMidi`; UI updates via
  posted messages only.

## Patching rules (follow these when adding a hook)

Every patch site is byte-verified before writing; a mismatch logs and leaves the
exe untouched, so a rekordbox update degrades features instead of crashing:

- `InlineHook(target, prologue, len, hook, orig)` — requires the exact prologue
  bytes from the offset table and `len >= 14`. The trampoline copies the prologue
  verbatim, so the chosen prologue must be position-independent (no RIP-relative
  operands); that constrains which bytes a table may pin.
- `PatchVtableSlot(slot, hook, orig, expectRva)` — refuses unless the slot holds
  exactly `g_base + expectRva`. Iso/mute hooks have graceful fallbacks
  (direct-address calls, no mirroring) when this fails.
- `PatchCode(addr, expect, data, len)` — memcmp-then-patch for direct byte
  rewrites (the `mov ecx, 0x70` mixer-gap immediate, the two waveform stub
  `call5` sites, the NOPed updater call `kRvaUpdaterAutoCall`).
- `InstallMidiHook` — IAT write at `kRvaIatMidiInOpen`, only after verifying the
  slot equals the live `winmm!midiInOpen` pointer.
- Hand-written stubs are emitted by `struct Asm` into `AllocNear()` memory
  (RWX, within rel32 reach of the image). Don't replace `AllocNear` with plain
  `VirtualAlloc`. The waveform stubs hardcode the register/stack contract at
  their patch sites (r13 = zoom inner, ebp = start, ebx = count, rdi = 1-based
  part index, rax = part vtable, 5th stack arg at the call site's `[rsp+20h]`,
  read as `[rsp+70h]` inside the read stub); moving a patch
  RVA silently breaks that contract — re-derive it from the disassembly.

Offset tables (`src/offsets.h`): `SelectTable()` runs first in `DllMain`,
compares the exe's PE header (`TimeDateStamp` + `SizeOfImage`, no file IO and
no version API: this DLL *is* version.dll and holds the loader lock) with each
table and points `R` at the match; code reads every rekordbox value as
`R->kName`, never from a version namespace. No match = log `unknown rekordbox
build` and install nothing; `[Debug] ForceTable=<version>` overrides (byte
checks still guard every patch). `kAbsent` values: every reader checks
`Has(R->kX)`; `LogAbsentValues()` names them at startup. Version quirks
belong in the table as fields, never `if (version == ...)` in code. No runtime
signature scanning.

Supporting a new rekordbox build = copy the newest header to `rb_<new>.h`
(rename the namespace, set `kVersionName`/`kBuildStamp`/`kImageSize` from
`pefile`), add `kTable_<new>` and its `kTables` entry in `src/offsets.h`, add
`RB_EXE_<new>` to `.env`, then re-find every value with the `tools/` scripts
until `py tools/check_offsets.py` (every table against its exe) exits 0 and
every "unexpected code"/"disabled" line is gone from the log. A value you
cannot prove yet may be `kAbsent` (U32 only): its feature turns itself off.
Start with `py tools/sigport.py --old-table <prev> --new-table <new>`: it
suggests most new RVAs from the previous exe, and every value you commit must
not DIFFER from it unless you can show why; quote the evidence in commit
messages so `py tools/check_evidence.py` can check it (write the version,
e.g. `7.2.19 0x2e2edd4: mov ...`, next to a quote for a non-newest table).
Dropping a build = delete its header, `kTable_<v>` and `kTables` entry.
Field offsets, slot indices and expected-byte arrays are not covered by
sigport and still need their own evidence. Check the JUCE version string
(`JUCE v…` in the exe) too: 7.2.19 moved to JUCE 8.0.8, which shifted
`juce::Component` fields and every widget offset behind them.

## macOS (mac/)

`mac/stemmixer.mm` is a separate port (one Objective-C++ file, stand-in for
rekordbox's `libcld.0.dylib`); `mac/install.sh` makes the ad-hoc signed copy
`~/Applications/rekordbox StemMixer.app` and never touches `rekordbox.app`.
The user plays live with the Mac: leave the copy installed and working after
every task (`sh tools/live.sh cycle` green).

```
sh mac/build.sh && sh mac/install.sh   # rekordbox closed; or: sh tools/live.sh cycle
python3 -m venv work/venv && work/venv/bin/pip install capstone lief numpy pyrekordbox   # system Python is PEP 668
work/venv/bin/python tools/live_check.py ; work/venv/bin/python tools/stem_check.py      # needs [Midi] Replay=1
```

- Signing: `install.sh` signs the copy with the local identity from
  `mac/make-signing-cert.sh` (`MAC_SIGN_IDENTITY`, default "StemMixer Local
  Signing") and the requirement "(Pioneer's designated requirement) or
  (identifier + certificate leaf hash)". Do not go back to ad hoc: macOS keys the
  microphone permission on the code identity and asks the user again after every
  install. Never sign with any other identity found in the keychain.
- Ini `~/Library/Application Support/StemMixer/StemMixer.ini`, log
  `~/Library/Logs/StemMixer.log` (appends; a session starts at `StemMixer loaded`),
  replay socket `midi.sock` and writer lock `deckstate.lock` next to the ini.
- No offset tables: functions, vtables and globals are resolved by mangled
  symbol at load. Field offsets are constants in the .mm with their arm64
  evidence in the comment above each (`<symbol>+0x<off>: <insn>`), found with
  `tools/rbmac.py`; the Evidence rules below apply. `check_offsets.py` /
  `sigport.py` are PE-only; `check_evidence.py` checks Mac quotes too when run
  on the Mac (`tools/evidence_mac.py`: `0x1xxxxxxxx: <insn>`,
  `<symbol>+0x<off>: <insn>`, `+0x<off>: <insn>` after a named function or
  address, `bl <target name>`), so write Mac evidence in those shapes. Prefer rekordbox's own symbolized getters (e.g. `DjMixerUnit::get*Position`)
  over chasing fields, and check a vtable / rekordbox's `RefCountedObjEx` magic
  before reading through a pointer (see `LiveObject`).
- Code patches (`PatchCode`: mixer gap, update block) need the
  `disable-executable-page-protection` entitlement `install.sh` adds; find the
  site by pattern inside the resolved function and verify it (`FindCode`,
  `X1StringBefore`), never by fixed address.
- Read-only rule on macOS too: no lldb, no `sample`/`spindump` (they attach), no
  `task_for_pid`. StemMixer's own log lines are the live evidence (it logs the
  vtable address points it finds).
- The user runs 3-stem mode (VOCAL / INST / DRUMS); BASS is untested by design.

## Gotchas in stemmixer.cpp

- `t_ourCall` (thread_local) prevents feedback loops *and* self-deadlock:
  `ApplyStem` holds `g_mx` while calling `CallSetIso` into rekordbox, and
  `HookSetIso` returns early when the flag is set. Any new call path that can
  re-enter a hooked method must extend this pattern.
- SEH (`__try/__except`) wraps every read/call into rekordbox memory. MSVC
  C2712 follows: **no C++ objects with destructors inside those `__try`
  scopes** — hence the raw `alignas(16) uint8_t rows[16]` juce buffers and the
  hand-built `juce::StringArray {data, allocated, used}` struct.
- All rekordbox function pointers are declared `__fastcall` (MS x64 ABI);
  `operator new` in the exe is `__cdecl`.
- Struct layouts assumed in the cpp (not in the offset tables): MSVC `std::map` node
  (left +0x00, parent +0x08, right +0x10, isnil +0x19, key +0x20, value +0x28),
  `juce::SpinLock` = one LONG, tile/image refcounts, vtable
  slot indices (PCM read = slot 6, repaint = 5, deleting dtor = 0), and the
  `djmdPlaylist` SQL schema (`ID`, `Name`, `Seq`, `Attribute=0`,
  `rb_local_deleted=0`).
- Waveform cache invalidation is a trick, not an API: write `-1` into the zoom
  worker's hidden-parts count (`inner + kZoomHiddenCount`) so the cache key can
  never match, and `-1` into texture-slot widths to force GPU re-upload. Parts
  not separated yet fall back to the full-mix waveform.
- In-mixer knobs are **borderless overlay windows** painted with GDI+, not JUCE
  children: the 2-deck gap is widened by patching an immediate,
  `HookMixerResized` hands the mixer its old 112 px centered, and strips are
  positioned by walking the live JUCE tree (`PartIsoControlComp<N>` → parent
  chain → mixer box rect at `kMixerBoxRect`). Strips only appear in `DjLayout == 0x12`
  (2-deck horizontal). Trackbars on the floating panel are inverted
  (`kIsoSteps - value`).
- rekordbox (7.2.19, 7.2.20) replaces its first big top-level window a few seconds after
  start. `UiThread` subclasses whatever it finds first, so `FollowOwnerWindow`
  (panel timer) re-finds the main window when `g_owner` dies, re-subclasses it
  and re-creates the strips (owned popups only follow their owner's z-order if
  created with it; `GWLP_HWNDPARENT` re-owning leaves them floating over other
  apps). Anything posted to `g_owner` before the switch is lost; the watch
  thread retries after its 2-minute timeout.
- `Upmgr rekordbox.exe` (rekordbox's update manager, same folder) loads the
  proxy `version.dll` too; `IsRekordbox()` keeps StemMixer inert there, but it
  keeps the file locked after rekordbox closes (`live.ps1 deploy` ends it).
- Track load detection: 3 unmutes of parts 0/1/2 within 50 ms (`HookSetMute`)
  resets a deck to unity; track *changes* without mute traffic are caught by
  comparing the per-deck audio-source pointer (`PollTrackChanges`).
- MIDI: a learned modifier's press is withheld until release; a tap with no jog
  movement flips the stem IN / OUT (`ModifierTap=2`, default; `g_out`, kept up to
  date by `TrackInOut` on every level change, also drives the pad LEDs) or is replayed to
  rekordbox (`ModifierTap=1`) so its own mapping still fires; jog messages are
  swallowed only while the modifier is held. Learn mode swallows everything and
  ends after 1500 ms of jog silence (polled by the panel timer — the panel
  exists even when hidden). `SaveDeckMidi` rewrites `[Midi]` keys in the ini.
- Gain model: values 0..255, unity 128, gain via the exe's 256-entry table
  (`g_gainTable` is null until hooks install; `FormatValue` falls back).
- Ini inventory: `[Parts]` stem→PART ids, `[Window] X/Y/ShowPanel`,
  `[Midi] Device, Deck<N>.VOCAL/INST/BASS/DRUMS/Jog, JogSensitivity,
  JogEncoding, ModifierTap, PadLeds, LogOut, LogIn, Replay` (Replay=1: `MidiReplayThread` serves `\\.\pipe\StemMixerMidi`, lines of hex MIDI forwarded straight to rekordbox under `g_midiFwdMx`, or with a `C ` prefix through `HandleMidi` first like the real controller (stem pads, jog, taps); `tools/memrec.py session --replay`), `[Import] WatchFolder1..9, Playlist,
  IntervalSeconds, LastImport, HideProgress` (LastImport written at runtime, FILETIME decimal;
  HideProgress=1 hides rekordbox's import windows during StemMixer's own `CallImport`, see "quiet imports"),
  `[Debug] ForceTable` (use that offset table on any build; testing only),
  `[Update] BlockAutoCheck` (default 1: NOP the startup `Upmgr rekordbox.exe -ua` call, `InstallUpdateBlock`).
  Live settings (`DjLayout`, `Enable4Stems`, `StemWaveformDisplay`) are read
  from rekordbox's own settings store, not the ini.

## Analysis tools (tools/)

| Script | What it does |
|---|---|
| `rb.py` | import-only library: pefile+numpy+capstone over `RB_EXE` (`dis()` prints capstone syntax: `[rcx + 0x420]`, direct call targets as VAs); `xrefs()` (cached RIP-relative scan), `func_of()` (.pdata bounds), `vtables_for()` (RTTI → vtable), `vt_owner()`, `call_refs()`, `dis()`, `cstr()`, `u32/u64` |
| `glob.py` `glob2.py` `glob3.py` `glob4.py` | "who writes/uses this global RVA" variants, annotating nearby RTTI names and strings |
| `mem.py` | ReadProcessMemory against the live rekordbox (`pid()`, `image_base()`, `q/d/read`, `settings(base, kRvaSettingsInstance)`, `write_code()` for live patch experiments) |
| `jtree.py` | dumps the live JUCE component tree (name/class/bounds); hardcodes the JUCE Component offsets (flags `0xe8`), keep them in sync with `juce_layout` |
| `gains.py` | prints live per-part gains (graph array → sender +0x50 → core +0x100 → source +0x2c8, hardcoded); parses `graph <hex> registered` lines from the log, so changing that log format breaks it |
| `pat.py` | byte-pattern search with containing function and caller count |
| `check_offsets.py` | static port gate: verifies every table `src/offsets/rb_<v>.h` against its exe (`RB_EXE_<v>`, newest falls back to `RB_EXE`; `--table <v>` for one): pinned bytes, function starts, vtable owners, patched slots, IAT thunks, gain table, `kBuildStamp`/`kImageSize`; `kAbsent` prints ABSENT; exit 0 = green, a table without exe counts as failed |
| `sigport.py` | second clue for a port: re-finds every `kRva*` of the previous version (`--old-table <v> --new-table <v>`, or `OLD_RB_EXE` with the newest table at `OLD_OFFSETS_REF`, default `main`) in the new exe by masked byte signature (RIP displacements/branch targets wildcarded; data RVAs via their ported code refs; identical small functions placed by neighbours). AGREE/DIFFER/TODO/UNSURE per name (a `kAbsent` value it finds = TODO); exit 1 on DIFFER |
| `gdec.ps1` + `ghidra/Decomp.java` | Ghidra pseudocode (`gdec.ps1 0x<rva> ...`) or references (`-Xrefs 0x<rva>`) from a pre-analysed project of `RB_EXE` (`GHIDRA_PROJECT`, default `work/port720/ghidra/rb720.gpr`), read-only, ~10 s per call, output in `work/ghidra-out/`. REA cannot reuse an existing Ghidra project on Windows and a fresh import of rekordbox.exe takes ~25 min, so build one project per exe version with `analyzeHeadless` (`GHIDRA_MAXMEM=12G`, `-loader-loadLocalLibraries false`) |
| `check_evidence.py` | checks commit-message evidence against the exe: `0x<rva>: <insn>`, `<insn> at 0x<rva>`, `0x<rva>: <hex bytes>`, `-> 0x<target>`; a quote next to a table version (`7.2.19`) is also tried against that table's exe; fails on a wrong quote or a commit touching `src/offsets.h`/`src/offsets/` with nothing checkable (`evidence: <sha>` commits repair the latter). Default range `main..HEAD`. macOS quotes via `evidence_mac.py` against the arm64 binary (skipped where it is absent; claims for a binary not on the machine make a commit SKIP, not FAIL) |
| `ui.py` `rclick.py` | synthetic input (physical pixels, DPI-aware): click, rclick, dblclick, drag, wheel, key, focus; screenshots |
| `offtables.py` | table paths and exes for the tools: `versions()`, `path(v)`, `source(v)`, `exe(v)`, `absent(src)` |
| `live.ps1` | fixed live-test steps against `REKORDBOX_DIR` (or `-RbDir <folder>`): `deploy` (close, build with no warnings, install, hash check), `start` (archive the log, launch through `explorer.exe`, wait for StemMixer's startup lines), `gate` (required startup lines incl. `-> table <v>`, no disabled/failed/unexpected), `stop` (WM_CLOSE, never kills), `cycle`; results in `work/live/` |
| `rbwin.py` | rekordbox process/main-window helper: `status`, `wait`, `close`, `rect`, `dialogs`/`dismiss` (rekordbox's `#32770` error boxes; never counted as the main window), `agents` (orphaned rekordboxAgent helpers) |
| `live.sh` | macOS counterpart of `live.ps1` against the StemMixer copy (`STEMMIXER_APP`): `deploy` / `start` (waits for `panel ready`, with `Replay=1` also the socket and the controller) / `gate` / `stop` (asks rekordbox to quit, never kills) / `cycle`; results in `work/live/` |
| `replay.py` | shared, cross-platform: `open_replay()` (pipe on Windows, Unix socket on macOS), StemMixer ini / log paths, `flx4_csv()`, `csv_inputs` / `press` / `hires_msgs` / `PipeMover` (memrec re-imports them; memrec itself is Windows-only) |
| `rbmac.py` | macOS binary, static and read-only: `dis '<symbol substring>'\|0x<addr>`, `callers 0x<addr>` (every `bl`/`b`), `sym '<substring>'`; caches the arm64 slice of `REKORDBOX_APP` + demangled `nm` in `work/mac/` |
| `live_check.py` | live check of StemMixer's deck-state publisher, driven only through the MIDI replay pipe: loads tracks (browse + Load), content IDs vs master.db, play/pause, BPM, every mixer value at MAX/MIN/MID, tempo; `--prepare` / `--stop` for other live tasks; result in `work/live/check-*.txt` |
| `request_check.py` | live check of the request playlist channel (`\\.\pipe\StemMixerRequests`, plan `2026-12-01_request-playlist.md`): PING, every error reply, ADD of a new tone file (lands in the collection once and in the playlist), ADD of a collection track with cues (joins the playlist, no second entry, cues kept), log lines; results read read-only from master.db; `--protocol-only` changes nothing; result in `work/live/request-*.txt` |
| `stem_check.py` | live check of the stem controls through the replay pipe's controller path (`C ` lines): per deck and stem, tap kills / restores (published level + the part's live gain), hold + jog moves the level exactly (gain == the exe's gain table), jog never reaches rekordbox, IN/OUT rule after fades, other stems untouched; `--rbdir` for another install; result in `work/live/stem-*.txt`. macOS: "gain" = StemMixer's logged `setPartIsoValue` call (no foreign-process reads), BASS skipped in 3-stem mode |
| `memrec.py` `memcorr.py` `memdump.py` | guided or MIDI-replayed memory recording, candidate analysis, offline pointer walks in a recording's `final.bin` (plan `2026-11-27_memory-recording.md`) |
| `deckstate.py` `deckstate_mock.py` | read / fake the `Local\StemMixerDeckState` block (`src/deckstate.h`; macOS: shm `/StemMixerDeckState`, live only while the `deckstate.lock` fcntl lock is held) |
| `loop_start.ps1` `loop_status.ps1` `loop_stop.ps1` `crushwatch.py` | supervise the unattended loop, see "Supervising the loop" below |
| `rms.py` | loopback RMS in dBFS of the default speaker (needs `soundcard`) |
| `strings.py` | ASCII+UTF-16 string dump of any binary to a file |
| `port_loop.ps1` | unattended port: runs `crush run -y` once per plan task (fresh context each run) until `check_offsets.py` is green or progress stops; each run's commits must pass `check_evidence.py` and `sigport.py` (no DIFFER) to count as progress, failures go into the next run's prompt; logs to `work/port-loop/`, blocks `git push` and system sleep while running |

Analysis workflow: find a string/xref with `rb.py` → identify the class with
RTTI (`vtables_for`, `glob*.py`) → confirm against the live process with
`mem.py`/`jtree.py` → pin the RVA + expected bytes in every `src/offsets/rb_<v>.h` (field in `RB_FIELDS`) → hook it
with the `Patch*`/`InlineHook` helpers.

## Supervising the loop (Hermes or a person)

The executor is Crush (`port_loop.ps1`, one plan task per run, fresh context).
A supervising agent (Hermes) or a person only starts, watches and stops it:

- **Start** only with `powershell -ExecutionPolicy Bypass -File tools\loop_start.ps1 -Plan <plan>`
  (detached through explorer.exe, returns at once). Never run `port_loop.ps1`
  in a foreground terminal tool: when that tool times out or its shell ends, the
  loop dies mid-run without its cleanup (2026-11-28: two loops died this way and
  left the pre-push hook blocking `git push`). `port_loop.ps1` refuses to start
  while another loop runs (two loops = two Crush runs fighting over the tree and
  the model server).
- **Watch**: `tools\loop_status.ps1` (loop/crush running, heartbeat age, last
  summary lines, next open task, last commits, last Crush steps) and
  `py tools\crushwatch.py` (live: every step of the running Crush session from
  `.crush/crush.db` - reasoning, tool call, result size, seconds per step). The
  loop writes a heartbeat to `summary.txt` every 5 min; older than ~7 min while
  "running" = stuck or dead.
- **Stop**: `tools\loop_stop.ps1` (crush, then the loop, then removes a leftover
  pre-push hook). It never closes rekordbox: `tools\live.ps1 stop` does.
- Do not edit a plan while its loop runs. Enable a plan's LIVE batch only when the
  PC can stay awake and unlocked for the batch.
- Keep plans short: when tasks are ticked, move their evidence verbatim into
  `.hermes/plans/evidence/<plan>.md` and leave heading + box + a pointer. The
  executor reads its task, not the whole file (a 1140-line plan cost a whole run
  of reading on 2026-11-28). Give live tasks a ready-made script
  (`tools/live_check.py`) instead of a recipe the model has to script itself.
- Signs to intervene: `crushwatch.py` shows only `view`/`ls`/`grep` calls for
  10+ steps (reading, not doing), the same command failing repeatedly, any
  debugger/memory-write attempt, or `loop_status.ps1` warnings.

## Conventions

- Match the existing style: anonymous namespace, `g_` globals, `kConstant`
  names, `// ---- section ----` banners, terse comments that explain *why* a
  byte pattern or offset was chosen.
- Every new internal assumption about rekordbox gets an expected-bytes check
  before it is relied on, and a log line on mismatch; features fail
  independently, never all-or-nothing.
- Log to `Log()` (it appends, timestamped); it is the only observability during
  testing and what `tools/gains.py` parses.

## Reverse engineering & plans

- Implementation plans live in `.hermes/plans/`. When asked to implement, follow
  the latest plan there and tick off completed steps.
- For information from the rekordbox binary (offsets, functions, structures), use
  the reverse-engineer-anything skill (REA with Ghidra) alongside the `tools/`
  scripts above: REA/Ghidra for decompilation and cross-references, `rb.py`/`glob*.py`
  for the established xref workflow, `mem.py`/`jtree.py` to confirm against the
  live process. Never guess offsets: every RVA gets expected bytes in its table.

## Evidence rules for offsets (no guessing)

A wrong offset still compiles, often passes a byte check, and only crashes or
misbehaves inside a running rekordbox. These rules exist because each one was
broken during the 7.2.19 port; follow them for every RVA, field offset, slot
index and expected-byte array.

1. **Evidence or `UNKNOWN`.** Every value you write or commit comes with the
   tool output that proves it: the disassembly line(s) or byte pattern, with
   their address. Quote it in the commit message (or the plan's step). If you
   cannot produce that output, write `UNKNOWN` in the plan and stop on that
   value; do not fill in a plausible number.
2. **Nothing carries over unchecked.** "Unchanged from the previous version"
   is a claim like any other and needs the same evidence. (7.2.19: two string
   helpers were left at their 7.2.14 RVAs; one had become an unrelated
   static-init stub.)
3. **Two independent clues per value.** `check_offsets.py` only proves that
   the bytes you pinned are at the RVA you pinned; if both came from the same
   wrong place it still passes. Back each value with a second, independent
   source: a known string or xref that leads to it, the caller count
   (`call_refs`), the vtable owner via RTTI (`vt_owner`/`vtables_for`), or
   the live process (`mem.py`/`jtree.py`). (7.2.19: the graph array was taken
   to hold players; following the factory showed it holds
   `DjPlayerStreamingEventSender`s with the player at `+0x50`.)
4. **Look for shifts across the whole class.** When one field moved, assume
   its neighbours moved too and check them (7.2.19: JUCE 8 moved every
   `juce::Component`-derived field by `+0x10`; the waveform image class moved
   by `-0x20`). Compare several accesses, not one.
5. **One value per step.** Find one value, run `py tools/check_offsets.py`,
   commit only when that value PASSes, then move to the next. Never batch a
   dozen unverified constants into one commit.
6. **Name the source of a call contract.** For a patch site or hook, write
   down which instructions establish the registers/stack slots you rely on
   (see the waveform stub contract above), not just the RVA.
7. **Live check before calling it done.** A port is finished when the
   static checker exits 0 *and* the log of a running rekordbox shows no
   `unexpected`/`disabled`/`failed` lines and the features have been tried.
   Say which features were not tried.
8. **The live rekordbox is read-only for analysis.** Only read its memory
   (`tools/mem.py`). No debugger attach, breakpoints (hardware or software),
   `Get/SetThreadContext`, thread suspension, memory/PEB writes or injection:
   a debugger script that timed out once left hardware watchpoints in every
   rekordbox thread, which crash rekordbox when the watched field is written.
   Answer "who writes this field" statically (`rb.xrefs`, `gdec.ps1`).
   StemMixer's own hooks are the only code that changes the process.

Keep tool output small so earlier evidence stays in context: write big dumps
(`rb.dis()` over large ranges, string dumps) to `work/` and grep them, and
disassemble tight address ranges.

## Git

- Stage explicit paths only (`git add <file>`), never `git add -A`/`git add .`;
  check `git diff --cached --stat` right before committing. Several agents and
  the IDE may work in this checkout at the same time and stage files.
- Do not push; the user pushes.