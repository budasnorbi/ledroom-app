# Reader on StemMixer (rekordbox 7.2.20, Windows)

Run with:
`powershell -ExecutionPolicy Bypass -File tools\port_loop.ps1 -Mode feature -Plan .hermes\plans\2026-11-27_reader-on-stemmixer.md -GhidraProject work\port720\ghidra\rb720.gpr`
(LIVE tasks need an unlocked desktop and a track collection; keep the PC unlocked.)

Read `AGENTS.md` first (Evidence rules, Patching rules, Threads, Git are mandatory).
Branch: `merge-reader`. Commit after every task, explicit paths only.
Every new value gets evidence quoted in the commit as
`0x<rva>: <mnemonic> <operands>` (from `rb.dis()`) so `py tools/check_evidence.py`
can check it. A value you cannot prove: write `UNKNOWN` + what you tried under the
task, commit the plan, go on. Never guess an offset.

## Target design (do not change it without writing why under the task)

- **Shared memory** `Local\StemMixerDeckState`, created by StemMixer
  (`CreateFileMappingW`, 4096 bytes). Layout in a new header `src/deckstate.h`,
  included by both the DLL and the Node addon:
  ```c
  #pragma pack(push, 8)
  struct DeckState {            // one deck
    double positionSec;         // playhead, seconds
    double bpm;                 // current tempo (after pitch)
    double pitchPercent;        // tempo slider, %
    uint32_t contentId;         // djmdContent.ID of the loaded track, 0 = none/unknown
    uint32_t playing;           // 1 = playing
    float fader, trim, eqHi, eqMid, eqLow, cfx;   // 0..1 as rekordbox stores them
    float stems[4];             // StemMixer's own levels, 0..1 (128/255 = unity)
    uint32_t valid;             // bit per field, see kDsValid* below; 0 = not found
  };
  struct DeckStateBlock {
    uint32_t magic;             // 'SMDS'
    uint32_t version;           // 1
    volatile LONG seq;          // seqlock: odd while writing
    uint32_t deckCount;         // ReadDeckCount()
    float crossfader;           // 0..1
    uint32_t validGlobal;
    DeckState deck[4];
  };
  #pragma pack(pop)
  ```
  Writer: odd seq, write, even seq (`InterlockedIncrement` both times). Reader copies
  and retries while seq is odd or changed.
- **Writer thread** `DeckStateThread` in `src/stemmixer.cpp` (new section
  `// ---- deck state (reader)`): every 5 ms reads rekordbox memory with `SafeRead`
  (SEH) only; it never calls rekordbox functions and never touches HWNDs. Started
  from `UiThread` after hooks. A field whose offset failed its byte check stays
  invalid (bit clear), others keep working.
- **contentId** is not read off-thread: the deck's file path is read from memory,
  and the ID is looked up on the message thread (`OwnerProc`, registered message
  `StemMixerDeckContent`) with the existing `QueryFirstInt`
  (`SELECT ID FROM djmdContent WHERE FolderPath = '<path>' AND rb_local_deleted = 0`),
  only when the path text changed (compare it in `DeckStateThread`; do NOT rely on
  `PollTrackChanges`: on 7.2.20 the audio source object is reused per deck, so its
  pointer does not change on a track load).
- **Node package** (`node/`): `trackChanges(cb)` keeps its old contract (array of 16,
  `ChangeIndexes`, empty array when rekordbox/StemMixer is not running) plus a new
  `trackState(cb)` that passes the full `DeckStateBlock` as an object. Reads the
  mapping with `OpenFileMappingW`; no `reader.dll`, no `ReadProcessMemory`.
  `getSongByID` unchanged.

## Phase A: layout (static, no rekordbox needed)

### A1 Flatten the repo
- [x] done
`git mv` (one commit, nothing else in it):
- `reader/node-addon-win` → `node`
- `reader/hotcue-tools` → `hotcues`
- `reader/ext-parser` → `ext-parser`
- `reader/reader-dll`, `reader/reader-dylib`, `reader/node-addon-mac` → `legacy/6.6/`
  (kept for reference, not built; their pointer chains are for 6.6.x only)
- `reader/readme.md` → `legacy/6.6/readme.md`
- merge `reader/.gitignore` lines into the root `.gitignore` with the new paths
  (`node/build`, `node/.yalc`, `hotcues/.venv-ai/`, …), then `git rm reader/.gitignore`.
- `reader/.vscode` → delete (`git rm -r`).
Check: `reader/` no longer exists; `git status` shows only renames; `git ls-files |
grep -E "\.pkl$|backups/|predictions/|genres/"` prints nothing.

Evidence (2026-11-27):
- `git status --porcelain` after the moves: 54 `R` lines
  (`reader/ext-parser/* -> ext-parser/*`, `reader/hotcue-tools/* -> hotcues/*`,
  `reader/node-addon-win/* -> node/*`, `reader/reader-dll/*`, `reader/reader-dylib/*`,
  `reader/node-addon-mac/*`, `reader/readme.md -> legacy/6.6/readme.md`) plus
  `D  reader/.gitignore`, `D  reader/.vscode/settings.json` and `M  .gitignore`.
  No other entries except the pre-existing untracked `.crushrc` and `.vscode/`.
- `ls reader` → `GetFileAttributesEx D:\Code\rekordbox-reverse-engineering\reader:
  The system cannot find the file specified.` (dir gone, no ignored leftovers:
  `git status --porcelain --ignored reader` printed nothing before the move).
- `git ls-files | grep -E "\.pkl$|backups/|predictions/|genres/"` → no matches.
- `src\build.bat` unchanged and still clean (exit 0, `stemmixer.cpp` +
  `Creating library ..\build\version.lib`, no warnings) - no `src/` files touched.
- Note: `legacy/6.6/node-addon-mac/yalc.lock` is tracked but matched by the merged
  `yalc.lock` ignore line, exactly as it was under `reader/.gitignore` before.

### A2 Docs for the new layout
- [x] done
`AGENTS.md` Layout: replace the `reader/` bullet with `node/`, `hotcues/`,
`ext-parser/`, `legacy/6.6/` (one line each). `README.md`: replace the
"rekordbox-reader (reader/)" section with a "Node package (node/)" section saying
it now needs StemMixer installed (filled in fully in D3). Commit.

Evidence (2026-11-27):
- `AGENTS.md` `reader/` bullet replaced by four bullets (`node/`, `hotcues/`,
  `ext-parser/`, `legacy/6.6/`); README `## rekordbox-reader (reader/)` section
  replaced by `## Node package (node/)` saying it needs StemMixer installed.
- `git diff --stat`: `AGENTS.md | 17 ++++++++++-------`,
  `README.md | 16 +++++++++++-----`.
- Grep of `AGENTS.md`/`README.md` for `(reader/)|reader/readme|hotcue-tools|node-addon`:
  only hit is the `legacy/6.6/` bullet's own file list (`node-addon-mac`,
  `readme.md`), i.e. no stale `reader/` paths left.
- No `src/` files touched, so no build/check_offsets run for this commit.

## Phase B: find the values (evidence; static first, LIVE confirms)

General method for every value (write the outputs under the task):
1. Static: find the getter/field with `tools/rb.py` (`dis`, `xrefs`, `vtables_for`,
   `vt_owner`, `call_refs`) and `tools/gdec.ps1 0x<rva>`.
2. Second clue: RTTI owner or caller count, AND a LIVE read with `tools/mem.py`
   that changes the way the value should (playhead grows ~1.0 s per s while playing,
   fader moves when dragged with `tools/ui.py drag`).
3. Put the offset in `src/offsets.h` (`namespace rb`, with a comment naming the
   instruction it comes from). Field offsets are not checked by `check_offsets.py`,
   so the commit message evidence is the only check: quote the instruction.

Start points you already have (all in `src/offsets.h`, all verified):
graph array `kGraphPlayersData/Count` → `DjPlayerStreamingEventSender` →
`+kSenderInner` (0x50) = IPlayer (DjPlayerUnit+0x158, vtable `kRvaPlayerIfaceVtbl`
0x58aef38) → `+kIfaceCore` (0x100) StretchablePlayerCore → `+kCoreSource` (0x2c8)
audio source. `tools/gains.py` already walks this chain live: copy its walk.

### B1 Write `tools/iplayer_slots.py`
- [x] done
For each slot of the IPlayer vtable (0x58aef38) until the next RTTI/COL or a
non-code pointer: print slot index, target RVA, `call_refs` count and its first 4
instructions (`rb.dis`). Mark trivial getters (`movsd xmm0, [rcx+X]; ret`,
`mov eax, [rcx+X]; ret`, `movzx eax, byte ptr [rcx+X]; ret`, or one indirection
`mov rax,[rcx+Y]; movsd xmm0,[rax+X]; ret`). Output to
`work/iplayer_slots.txt`, commit only the script. Run from repo root.

Evidence (2026-11-27):
- `py tools/iplayer_slots.py` (repo root) -> `work/iplayer_slots.txt`, stdout:
  `IPlayer vtable 0x58aef38  exe ...work\rb7220\app\rekordbox.exe (63993b0 bytes)  owner .?AVDjPlayerUnit@rbxfrm@@`,
  `slot 101: next COL (RTTI) -> 0x5a38ce0, vtable ends after 101 slots`,
  `trivial getters (4):` (report lines below). Python check: slot indices 0..100
  each present exactly once.
- Walk agrees with `offsets.h`: slot 82 `rva 0x2eeda40` = `kRvaSetPartMute`,
  slot 83 `rva 0x2eeda20` = `kRvaSetPartIso` (both `mov rcx, qword ptr [rcx + 0x100]`
  = `kIfaceCore`), RTTI owner `.?AVDjPlayerUnit@rbxfrm@@` with COL offset 0x158
  (same as `check_offsets.py`'s `kRvaPlayerIfaceVtbl` line), 101 slots = the count
  the sender-vtable comment already records.
- The four getters found (report lines):
  `slot 93   rva 0x115a1d0  calls 0      GETTER ptr [rcx+0x190]`
  `slot 94   rva 0x115a1e0  calls 0      GETTER ptr [rcx+0x1a8]`
  `slot 99   rva 0x2eed360  calls 0      GETTER byte [[rcx+0x1e8]+0x118]`
  `slot 100  rva 0x2eed340  calls 0      GETTER byte [[rcx+0x1e8]+0x11a]`
- Deviation (marker patterns only, script as specced otherwise): none of the four
  getter patterns listed above matches any slot - the vtable is 101 forwarding
  functions, the closest shapes are `mov rax,[rcx+X]; ret` and
  `mov rax,[rcx+Y]; movzx eax, byte ptr [rax+X]; ret`, so the script marks those
  two as well (else the marker output is empty and B3 re-derives by hand).
  Consequence for B2-B4: position/BPM are not direct double getters on IPlayer;
  candidates are the forwarders into `[rcx+0x100]`/`+0x108`/`+0x148`/`+0x1e8`
  (see `work/iplayer_slots.txt`).
- `py tools/check_offsets.py` -> `checks failed: 0` (nothing in src/ changed);
  `py tools/check_evidence.py HEAD~1..HEAD` -> `PASS 3f1211e ... (4 ok, 0 wrong)`.

### B2 Playhead position (seconds)  — LIVE
- [x] done
Candidates: double getters from B1. Live: load + play deck 1 (recipe of
`.hermes/plans/2026-11-26_live-test-7-2-20.md` L2), read each candidate with
`mem.py` twice 2 s apart: the right one grows by ~2.0 (in seconds, or 2*sampleRate
in samples: then record the divisor and where the sample rate is). Pause: it stops.
Pin as `kIfacePosition…` (field offset path from IPlayer) in `offsets.h`.
- Evidence (2026-11-27; deck 1 = `hankós kattogós [N8rjlGnw9r4].m4a`, 32-beat loop on):
- Deviation: B1 produced no scalar getters (101 forwarders), so the candidate
  set was extended one hop deeper - every object pointer reachable from IPlayer
  (`iface+0x100..0x1FF`) plus iface/core/src/state themselves. Position found
  at `IPlayer + 0x168` -> `rbxfrm::DjSyncMasterBehavior`.
- Differential scan (`work/b2_scan2.py`, walk graph -> `kGraphPlayersData` ->
  sender -> `kSenderInner` as in `tools/gains.py`), interval 2.012 s:
  `INT-SMP     iface+168    +0x130  4601955 -> 4692271  d=90316 (44895/s)`
  `DOUBLE-SEC iface+168    +0x138  104.352721 -> 106.400703  d=2.0480 (1.02/s)`
  `DOUBLE-SEC iface+168    +0x148  248.214286 -> 253.093079  d=4.8788 (2.43/s)` (beat pos, unused)
  `DOUBLE-SEC iface+168    +0x150  248.000000 -> 253.000000  d=5.0000 (2.49/s)` (beat pos, unused)
- Pause/resume: paused reads `paused: samples 4977178 secs 112.861179` twice
  (frozen); after `tapped space`: `playing: samples 4997622 secs 113.324762`,
  then loop wrap `4493883 / 101.902109`, then `4582318 / 103.907438` = +2.005 s
  over 2 s.
- Deck really played: `py tools/rms.py 3 "Speakers (Realtek(R) Audio)"` ->
  `-29.3 dBFS` / `-15.7 dBFS` playing, `-99.3` paused (the Windows default
  speaker is the HDMI monitor, so the device name must be given explicitly).
- Owner: `obj 0x16c3d5d4030 vtbl rva 0x58b4810` ->
  `(93014032, 0, '.?AVDjSyncMasterBehavior@rbxfrm@@')` via `rb.vt_owner`.
- Static proof (`rb.dis`, vtable slot 4 = 0x2f4e770 is the per-tick update):
  `0x2ef05b4: mov rcx, qword ptr [rcx + 0x168]` (IPlayer slot 37 forwarder into the behavior)
  `0x2f4ec5c: mov qword ptr [rdi + 0x130], rax` (int64 sample position)
  `0x2f4ec7c: vdivsd xmm1, xmm1, xmm0` (divisor = sample rate at `[rdi+0x70]+0x1f0`)
  `0x2f4ec80: vmovsd qword ptr [rdi + 0x138], xmm1` (seconds = samples / rate)
- Pinned in `src/offsets.h` as `kIfacePositionObj=0x168`, `kPositionSamples=0x130`,
  `kPositionSeconds=0x138` (one value per commit: e63c7c5, e51de59, 978ed88).
  `src\build.bat` clean; `py tools/check_offsets.py` -> `checks failed: 0`;
  `py tools/check_evidence.py HEAD~3..HEAD` -> `PASS` (4 ok, 0 wrong).
- Test-side findings for later LIVE tasks: VK injection (`tools/ui.py key`,
  `rbkeys press`) is ignored by this rekordbox - real scan codes work
  (`work/live/press.py space|ctrl1`); `ui.py focus` and `rbkeys do` (without
  `--here`) call SW_RESTORE and un-maximize the main window
  (`work/live/frontmax.py` keeps it maximized); `mem.d()` is a DWORD - doubles
  need `struct.unpack('<d', read(a,8))`.

### B3 Playing flag  — LIVE
- [x] done
Byte/bool getter from B1 that is 1 while playing and 0 after pause (toggle with
`tools/rbkeys.py do play1`, read with `mem.py` each time, 3 toggles).

- B1's two byte getters are NOT the playing flag: `[[rcx+0x1e8]+0x118]` (slot
  99) and `[[rcx+0x1e8]+0x11a]` (slot 100) read 0 in both playing and paused
  state; `*(IPlayer+0x1e8)` is `rbxfrm::DjPlayerMixPointLink` (live vtable rva
  0x58af5a8), not transport state.
- Byte-level differential scan playing-vs-paused over every object reachable
  from IPlayer (`work/b3_scan.py`, diff `work/b3_diff1.txt`): 55 bytes differ,
  6 are clean 0/1. Rejected: `DjPlayerUnitState+0x1e8` (176/224 garbage on
  empty decks), `DjKeySyncSlaveBehaveDispatcher+0x218` (transient 0/1/2).
  Fallback kept: `DjSyncMasterBehavior +0x160/+0x190/+0x1ac` (three bytes
  flipping together). Chosen: `DjPlayerState + 0x10`.
- Owner (two independent clues): live `*(IPlayer + 0x120)` carries vtable rva
  0x58acc60 on every deck, `rb.vt_owner` ->
  `(92982368, 0, '.?AVDjPlayerState@rbxfrm@@')`; independently
  `rb.vtables_for('.?AVDjPlayerState@rbxfrm@@')` -> `(0x58acc60, COL 0)`.
- Static (AudioPlayerState base of DjPlayerState: playing byte +0x10, loop
  +0x12, position int +0x14, source ptr +0x20), from `rb.dis`:
  `0x2ef06d4: mov r8, qword ptr [rcx + 0x120]` (IPlayer use site)
  `0x2ef070e: mov rax, qword ptr [r8 + 0x20]` (reads the source member)
  `0x1132732: cmp byte ptr [rcx + 0x10], 0` (gates the position/loop check)
  `0x11327a6: cmp byte ptr [rcx + 0x10], 0` (base query)
  `0x2ed091e: cmp byte ptr [rcx + 0x10], 0` (DjPlayerState vtable override)
  `0x2dc56a1: mov byte ptr [rcx + 0x10], bl` (stop/reset, bl=0)
  `0x2dc576c: mov byte ptr [rcx + 0x10], 0` (base ctor)
  The store that sets +0x10 = 1 on play was not located: all 1183
  `mov byte ptr [reg + 0x10], ...` in .text (`work/b3_stores.py`) were
  filtered; none loads an object via `[reg + 0x120]` and stores 1 (the 7
  near-miss functions are unrelated classes; Ghidra confirmed 0x2ecaa40 is a
  bool setter on a +0x2d0 member and 0x10d2633 a hash-table class). The
  reader does not need it.
- LIVE, 5 toggles + Cue (`work/b3_toggles.py`, reads via `mem.py`; deck 1
  hankos kattogos with 32-beat loop on; playhead secs = kPositionSeconds):
  ```
  start (stopped)   secs 104.263  o120+010=0
  t1 space -> play  secs 105.458  o120+010=1
  t2 space -> pause secs 105.506  o120+010=0  (secs frozen)
  t3 space -> play  secs 106.652  o120+010=1
  t4 space -> pause secs 106.743  o120+010=0  (secs frozen)
  t5 space -> play  secs 107.890  o120+010=1
  cue1 A, stopped   secs 104.263  o120+010=0
  ```
  The flag is 1 exactly while the playhead advances and 0 while frozen;
  decks 2-4 (empty) read 0 throughout; deck left stopped at the cue point.
- Deviation: toggled with `py work/live/press.py space` (real scan code;
  play1 = space per `py tools/rbkeys.py list`) instead of `tools/rbkeys.py
  do play1` - VK injection is ignored by this rekordbox (B2 finding). Cue
  via `press.py a` (cue1); pressed once only, a second press would clear the
  stored cue point (track data).
- Pinned in `src/offsets.h` as `kIfacePlayerState=0x120`,
  `kPlayerStatePlaying=0x10` (one value per commit: 1ba4f3e, a09575a).
  `src\build.bat` clean; `py tools/check_offsets.py` -> `checks failed: 0`;
  `py tools/check_evidence.py HEAD~2..HEAD` -> PASS (2 ok, 5 ok, 0 wrong).

### B4 BPM and pitch  — LIVE
- [ ] done
Current BPM (double or float) and tempo-slider %. Check: track BPM from the
browser/`hotcues` DB (×100 in djmdContent.BPM), nudge pitch with the keyboard
action from `tools/rbkeys.py` and see both change.

### B5 Loaded file path  — LIVE
- [ ] done
Load a known file; scan the IPlayer / core / source objects (≤0x1000 bytes each,
one pointer level) with `mem.py` for a `juce::String` (UTF-8 char*) whose text
ends with that file name. Pin the path of offsets. Second clue: the field is
written by a function that `rb.xrefs`/Ghidra ties to track loading.

### B6 Mixer: channel fader, trim, EQ hi/mid/lo, CFX, crossfader  — LIVE
- [ ] done
Two routes, take the first that gives evidence:
(a) the JUCE tree: `tools/jtree.py` finds the mixer knobs/faders by name
(`MixerControlComp<N>` children, see `FindMixerSlots` in `src/stemmixer.cpp`); the
value lives in the slider's `juce::Value` — find its offset from JUCE 8.0.8
`juce::Slider` and confirm with `mem.py` while dragging the knob with `ui.py`.
(b) the mixer model behind `kRvaMixerPanelVtbl` (MixerControlPanel): getters
used by its `paint`/`resized`. Record which route, per control, under the task.
Each control is one value: commit one at a time (rule 5).

## Phase C: StemMixer publishes (static build, then LIVE)

### C1 `src/deckstate.h` + mapping
- [ ] done
Add the header from "Target design" (`static_assert(sizeof(DeckStateBlock) <= 4096)`),
create the mapping in `UiThread` after `InstallHooks`, log
`deck state: shared memory ready` or the `GetLastError()` on failure.
`src\build.bat` must build with no warnings.

### C2 `DeckStateThread`
- [ ] done
5 ms loop; for each deck (use the same graph walk as `PollTrackChanges`) fill the
fields found in B2–B6 with `SafeRead`; set the `valid` bit only when the read
succeeded and the offset's byte check at startup passed. Stems from the existing
level array (`kIsoSteps` scale → 0..1). Seqlock as specified. Stop the thread at
`DLL_PROCESS_DETACH` (flag + join with timeout, never TerminateThread).

### C3 contentId via the message thread
- [ ] done
On path change post `StemMixerDeckContent` to `g_owner`; `OwnerProc` runs the
`QueryFirstInt` lookup (escape `'` in the path) and stores the ID. Log
`deck N: content id <id>`. Mind `FollowOwnerWindow`: a post lost during the
window switch must be retried on the next 250 ms tick.

### C4 LIVE check of the publisher
- [ ] done
`tools/live.ps1 cycle`, then a new `tools/deckstate.py` (reads the mapping via
ctypes `OpenFileMappingW`, prints one line per deck). Evidence: position grows
while playing, playing flips, contentId equals the ID `hotcues` / pyrekordbox gives
for that file, fader/EQ values move when dragged. `gate` must stay clean.

## Phase D: Node package on the shared memory

### D1 Addon reads the mapping
- [ ] done
`node/rekordbox-reader.cpp`: replace `LoadLibrary(reader.dll)`/`getData` with
`OpenFileMappingW(FILE_MAP_READ, …, L"Local\\StemMixerDeckState")` + seqlock copy
(retry open every 1 s while it is missing → empty array to JS, as today). Include
`../src/deckstate.h` via `binding.gyp` `include_dirs`. Keep the 2 ms poll and
change detection. `git rm node/reader.dll`; `node/index.js` exports unchanged.

### D2 `trackState(cb)` + types
- [ ] done
New export passing `{ deckCount, crossfader, decks: [{positionSec, bpm, …, valid}] }`;
add the types to `node/index.d.ts`; bump `node/package.json` to 2.0.0 (old 6.6.x
users must stay on 1.x). Map the 16 legacy indices from the new fields
(fader, position, bpm, playing, contentId, eqLow/Mid/Hi for decks 1–2).

### D3 Build + test script + docs
- [ ] done
`cd node && npm install && npm run configure && npm run build` must succeed;
`node/test.js` prints changes for 10 s. LIVE: with rekordbox playing, the output
shows the position growing. README "Node package (node/)" section: install
StemMixer first, then the yalc steps from `legacy/6.6/readme.md`.

## Phase E: HUMAN (not for Crush; no boxes, the loop only counts "- [ ]")
- mac: `mac/stemmixer.mm` publishing the same block (POSIX shm), separate plan.
- user: merge `merge-reader`, decide on archiving github rekordbox-reader.
