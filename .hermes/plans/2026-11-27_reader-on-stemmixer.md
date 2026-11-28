# Reader on StemMixer (rekordbox 7.2.20, Windows)

Run with:
`powershell -ExecutionPolicy Bypass -File tools\port_loop.ps1 -Mode feature -Plan .hermes\plans\2026-11-27_reader-on-stemmixer.md -GhidraProject work\port720\ghidra\rb720.gpr`
**Offline until the LIVE batch:** every task above the "LIVE batch" section works
from the exe, Ghidra and the memory recordings in `work/rec/` (`tools/memcorr.py`,
`tools/memdump.py`) and the mock publisher (`tools/deckstate_mock.py`). Do NOT
start rekordbox for them. The LIVE batch at the end needs rekordbox (started by
`tools/live.ps1`) and an unlocked, awake PC, but no person.

Read `AGENTS.md` first (Evidence rules, Patching rules, Threads, Git are mandatory).
Branch: `merge-reader`. Commit after every task, explicit paths only.
Every new value gets evidence quoted in the commit as
`0x<rva>: <mnemonic> <operands>` (from `rb.dis()`) so `py tools/check_evidence.py`
can check it. A value you cannot prove: write `UNKNOWN` + what you tried under the
task, commit the plan, go on. Never guess an offset.

## Test tracks (use these in every LIVE task)

Both are in the collection (read from master.db with pyrekordbox, `py` has it):

| | Track A (main) | Track B (for "load another track") |
|---|---|---|
| File | `D:\Songs\songs\Warmup\Marianela (Que Pasa) (Intro Clean)-5A-124.mp3` | `D:\Songs\songs\Warmup\Afrojack, Lucas & Steve - Control (Extended Mix).flac` |
| djmdContent.ID | 242355937 | 122197998 |
| Title in rekordbox | `Marianela (Que Pasa) [Intro Main]` | `Control (Extended Mix)` |
| BPM (DB value / 100) | 124.00 | 130.00 |
| Search box text | `marianela` | `control extended` |

- Load = search box text, then drag the row onto the deck (L2 recipe of
  `.hermes/plans/2026-11-26_live-test-7-2-20.md`). Track A on deck 1, track B on
  deck 2 unless a task says otherwise.
- Expected values: B4 BPM at 0 % pitch = 124.00 / 130.00; B5 path text = the
  file above; C3/C4 contentId = the ID above.
- master.db stores `FolderPath` with forward slashes
  (`D:/Songs/songs/Warmup/...`): C3's lookup must match that form, so convert
  backslashes from the in-memory path if it has them.
- Do not edit, re-analyse or delete these tracks; do not change their cues.

## Live process: READ ONLY (hard rule, added after B5 run 1)

rekordbox may be the user's live DJ set. Toward the running rekordbox you may only
READ memory (`tools/mem.py`, `ReadProcessMemory`, `VirtualQueryEx`) and send the UI
input the plan allows. NEVER:
- attach a debugger (`DebugActiveProcess`, WinDbg/x64dbg/cdb), set hardware or
  software breakpoints, `GetThreadContext`/`SetThreadContext`, `SuspendThread`;
- write its memory (`WriteProcessMemory`, `mem.write_code`, `VirtualProtectEx`),
  touch its PEB or anti-debug flags, inject threads or DLLs;
- leave menus or dialogs open: press `esc` before ending the run.
(B5 run 1 left hardware watchpoints in every rekordbox thread after a timed-out
debugger script; a later write to the watched address would crash rekordbox.)
"Who writes this field" is answered statically (`rb.xrefs`, `tools/gdec.ps1`,
`rb.dis` of the candidate functions), never by watching the live process.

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
- [x] done
Current BPM (double or float) and tempo-slider %. Check: track BPM from the
browser/`hotcues` DB (×100 in djmdContent.BPM), nudge pitch with the keyboard
action from `tools/rbkeys.py` and see both change.

Both values are fields of `rbxfrm::DjSyncMasterBehavior`, the object at
`IPlayer + 0x168` (`kIfacePositionObj`, whose slot 4 update was pinned in B2).
Second clue: `rb.vt_owner(0x58b4810)` ->
`(93014032, 0, '.?AVDjSyncMasterBehavior@rbxfrm@@')` (93014032 = 0x58b4810)
and `rb.vtables_for('.?AVDjSyncMasterBehavior@rbxfrm@@')` ->
`[(93014032, 0), (93014464, 56), (93014144, 72)]`; live, the `+0x168` objects
of both loaded decks carry that vtable (`mem.py`: `deck 1 beh 0x16c3d5d4030
vt 0x7ff7bbb74810 -> rva 0x58b4810`, `deck 2 beh 0x16c3d5d43f0 ... -> rva
0x58b4810`).

- `beh + 0x120`, double: current **playing** BPM, the beat-grid BPM times
  (1 + tempo ratio + jog nudge) -> `DeckState.bpm`. The per-tick update builds
  the factor from 1.0 (the constant at RVA 0x58c90c8) and multiplies the grid
  BPM returned by `call [rax + 0x60]`:
  ```
  0x2f4e86e: vmovsd xmm6, qword ptr [rip + 0x297a852]
  0x2f4e89e: vmovss xmm0, dword ptr [rdi + 0x1a8]
  0x2f4e8a6: vcvtss2sd xmm0, xmm0, xmm0
  0x2f4e8aa: vaddsd xmm6, xmm0, xmm6
  0x2f4e8d5: vmovss xmm0, dword ptr [rcx + 0xf0]
  0x2f4e8e1: vaddsd xmm7, xmm0, xmm6
  0x2f4e8f5: call qword ptr [rax + 0x60]
  0x2f4e8f8: vmulsd xmm1, xmm0, xmm7
  0x2f4e8fc: vmovsd qword ptr [rdi + 0x120], xmm1
  ```
  It is recomputed after the loop-range check and zeroed when the deck has no
  position object (the je below jumps to the store of rbp = 0):
  ```
  0x2f4ea1b: vmulsd xmm1, xmm0, qword ptr [rdi + 0x120]
  0x2f4ea58: vmovsd qword ptr [rdi + 0x120], xmm1
  0x2f4e860: je 0x2f4ebfc
  0x2f4ebfc: xor ebp, ebp
  0x2f4ebfe: mov qword ptr [rdi + 0x120], rbp
  ```
- `beh + 0x1a8`, float: the **tempo slider** as a ratio, slider percent / 100
  (rekordbox's range is +/-8 %, so +/-0.08) -> `DeckState.pitchPercent` = this
  x 100. Copied out of the tempo control behind `beh + 0xc0` every tick:
  ```
  0x2f4e806: mov rdx, qword ptr [rdi + 0xc0]
  0x2f4e80d: mov rax, qword ptr [rdx]
  0x2f4e810: mov ecx, dword ptr [rax + 0xec]
  0x2f4e816: mov dword ptr [rdi + 0x1a8], ecx
  ```
  The jog/platter nudge is *not* in this field: it is a float at
  `*(*(beh + 0xc0)) + 0xf0`, read straight into the BPM factor
  (`0x2f4e8d5: vmovss xmm0, dword ptr [rcx + 0xf0]`), so +0x1a8 is the slider
  position alone, which is what the design's "tempo slider, %" asks for. The
  float at +0x1a0 (`0x2f4e8bf: vmulss xmm1, xmm0, dword ptr [rax]` /
  `0x2f4e8c3: vmovss dword ptr [rdi + 0x1a0], xmm1`) is (1 + ratio) times the
  per-beat tempo the update measures - the lock target, not the slider.
- LIVE (verbatim, `py work/b4_scan.py read <deck> <obj> <off>`; deck 1 hankos
  kattogos analyzed 142.989990, deck 2 analyzed 140.023337, both stopped;
  decks 3/4 empty):
  ```
  deck 1 +0x120 bpm     o168+0x120  D 143.027414  F -0.000000  I -1837775041  B 63
  deck 1 +0x1a8 ratio   o168+0x1a8  D 0.000000  F -0.000000  I -2147483648  B 0
  deck 1 +0x10 playing  o120+0x10  D 0.000000  F -0.000000  I -1308622848  B 0
  deck 2 +0x120 bpm     o168+0x120  D 143.027411  F -0.000000  I -1917575101  B 67
  deck 2 +0x1a8 ratio   o168+0x1a8  D 0.000000  F 0.021454  I 1018151040  B 128
  deck 2 +0x10 playing  o120+0x10  D 0.000000  F 0.000000  I 0  B 0
  deck 3 +0x120 bpm     o168+0x120  D 0.000000  F 0.000000  I 0  B 0
  deck 3 +0x1a8 ratio   o168+0x1a8  D 0.000000  F 0.000000  I 0  B 0
  deck 4 +0x120 bpm     o168+0x120  D 0.000000  F 0.000000  I 0  B 0
  deck 4 +0x1a8 ratio   o168+0x1a8  D 0.000000  F 0.000000  I 0  B 0
  ```
  The BPM is per-deck and 0 with no track (the `xor ebp, ebp` store above);
  the ratio is 0 on every deck whose slider is at unity, including deck 2
  before it was synced.
- The BPM field is the *played* tempo, the position fields are track-domain.
  Deck 2 playing while locked to deck 1 (verbatim,
  `py work/live/press.py n` then `py work/b4_rate.py 2 3 5`):
  ```
  deck 2 beh 0x16c3d5d43f0 samples 15
    t=   0.000 sec=    4.1626 beat=   9.7133 bpm=142.930434 bpff=142.98999 ratio=+0.021357
    t=   0.201 sec=    4.3369 beat=  10.1192 bpm=143.013824 bpff=142.98999 ratio=+0.021357
    ...
    t=   2.808 sec=    6.9951 beat=  16.3240 bpm=142.930434 bpff=142.98999 ratio=+0.021357
  dsec=2.8326 dbeat=6.6107 over 2.808 s -> 60*dbeat/dsec = 140.029876
  mean bpm field = 142.991587
  ```
  `60 * d(beat +0x148) / d(seconds +0x138)` = 140.0299 is the *analyzed*
  140.023337, while the field at +0x120 reads ~143.0 = 140.02 x 1.0214, which
  is exactly what the static formula says. Deck 1 at rest earlier in the same
  session (ratio 0): `+0x120` 142.942228/143.027414 alternating while playing,
  `dsec=3.7973 dbeat=9.0480 over 3.810 s -> 60*dbeat/dsec = 142.964090`,
  `mean bpm field = 142.980561`, i.e. the field equals the measured rate to
  within the +-0.04 the fine-lock wobble gives.
- The slider field moves when the tempo changes, proven with the UI. Deck 1
  cued and playing (`press.py a`, `press.py space`, `o120+0x10` byte0 = 1),
  deck 2 loaded by dragging a browser row onto its `VirtualDeckPanel` (log:
  `18:53:24.665 deck 2: track loaded, stem levels reset`), then
  `py tools/ui.py click 2504 313` = deck 2's `CustomTextButton 'SYNC'
  2482,302 44x22`:
  ```
  before: deck 2 +0x120 140.023337   +0x1a8 -0.000000
  after:  deck 2 +0x120 143.027411   +0x1a8 +0.021454   +0x1a0 142.918411
  invariant: 140.023337 * (1 + 0.021454) = 143.027398 vs field 143.027411
             (float32 ratio), and 143.027411 == the master deck's 143.027414
  ```
  While deck 2 played locked to the master, +0x1a8 oscillated
  +0.020846/+0.021454/+0.022050 as rekordbox fine-locked and +0x120 followed
  it; at rest it sits on the slider value. Both decks left stopped.
- Deviation: the DB check is impossible on this version - 7.2.20's library is
  encrypted, so `djmdContent.BPM` cannot be read (`py work/b4_dbfind.py`,
  first 8 bytes of every candidate; none is `SQLite format 3`):
  ```
  master.db                                                  14143488 7782f1a3f1529ba0
  master.backup.20261127.db                                  12881920 8c1d374962de0afa
  ```
  Replaced by the tempo measured from the beat grid
  (`60 * d(beat)/d(seconds)` = 142.964 / 140.030 against the fields'
  142.98 / 143.01) plus the zero-on-empty-deck clue.
- Deviation: no tempo/pitch action is bound in the active preset
  (`py tools/rbkeys.py list` of `rekordbox_0000000000000.mappings`: play1
  space, cue1 A, play2 N, cue2 H, load1 1, load2 2, loop32_1 ctrl+1, loop16_1
  ctrl+2, autoloop1 shift+F, reloop1 G, back16_1 ctrl+A, fwd16_1 ctrl+D,
  zoomin =, zoomout -, zoomreset shift+=, search alt+F, searchlist ctrl+F),
  and binding one would edit preferences, which is forbidden. The tempo was
  moved with the SYNC button instead - a pure transport action that really
  changes it.
- Deviation: `DeckTempoSlider@djplay` is `0x0 vis=0` for both decks in this
  layout and no visible tempo `Slider` exists anywhere in the tree
  (`work/b4_jtree2.txt`), so `ui.py drag` on the fader was not possible either;
  switching `DjLayout` would edit preferences.
- Deviation: keys sent with `py work/live/press.py <key>` (real PS/2 scan
  codes) because VK injection is ignored by this rekordbox (B2 finding); the
  UI was driven blind from `jtree` coordinates, screenshots being unreadable
  here. `lblEditBpm` and `TempoRange` were never clicked (track data /
  preference).
- Pinned in `src/offsets.h` as `kBehaviorBpm=0x120`,
  `kBehaviorTempoRatio=0x1a8` (one value per commit: 793755d, 8ccb7b2).
  `src\build.bat` clean; `py tools/check_offsets.py` -> `checks failed: 0`;
  `py tools/check_evidence.py HEAD~1..HEAD` -> PASS (14 ok, then 10 ok,
  0 wrong).
- Leftover runtime state (not track data, not written to disk): deck 2 keeps
  the +2.1454 % tempo offset SYNC applied - this layout exposes no control to
  reset it - and its playhead is a few seconds into the track. Both decks are
  stopped.

### B5 Loaded file path (and content ID)  — OFFLINE
- [x] done
No rekordbox: walk the chain in the recordings' memory copies with
`tools/memdump.py` (same q/d/f/cstr calls as `mem.py`, on `final.bin`).

Leads (from B5 run 1 and the recordings):
- Chain: IPlayer -> `+0x120` DjPlayerState (`kIfacePlayerState`) -> `+0x30`
  UiPlayer@djplay -> `+0x130` pointer to the path text (UTF-8, forward slashes).
  Already confirmed offline (2026-11-28):
  `py tools/memdump.py work/rec/20261127-230053 walk "deck1.state(iface+0x120)" 0x30 0x130`
  -> `UiPlayer@djplay` -> text `D:/Songs/songs/Warmup/Marianela (Que Pasa) (Intro Clean)-5A-124.mp3`
  (Marianela was the last track loaded on deck 1 in that recording).
- The same string is also reached via `sender -> +0x5a0 -> +0x90` (+0x140, class
  `DjPlayerAudioSourceInfo`). An RTTI name mentions
  `UiPlayer::loadSongFile(MovableItemBasicInfo const*, eLoadType, bool, int, int)`.
- Content ID candidates (memory-recording plan, R1): `UiPlayer::PlayHistoryManager +0x2c`
  and `djmonitor::DJStatusSender::DJPlayerAccess +0x58`; in `work/rec/20261127-230053`
  deck 1's must read 242355937 (Marianela).

Steps:
1. Walk the path chain for deck 1 AND deck 2 in all three recordings
   (`work/rec/20261127-224157`, `work/rec/20261127-230053`,
   `work/rec/20261127-232537-replay`; three separate moments, two rekordbox
   processes). Each must give a full path of an existing file under `D:/Songs`;
   two different recordings with different deck 1 tracks = the behaviour clue.
   Write the walk outputs under the task.
2. Static clue: `rb.vt_owner` of the object at +0x30 must be `UiPlayer@djplay`;
   find a read or write of `[reg + 0x130]` in UiPlayer's methods (functions near
   its vtable, or `tools/gdec.ps1` of `loadSongFile`; locate it via the RTTI
   string with `rb.cstr`/`rb.xrefs`) and quote it as `0x<rva>: <insn>`.
   Same for the `+0x30` load from DjPlayerState if you can.
3. Pin `kPlayerStateUiPlayer = 0x30` and `kUiPlayerPath = 0x130` in
   `src/offsets.h` (one commit each, evidence in the message).
4. Content ID (optional, saves C3's DB lookup): find the chain from a deck root
   to one of the candidates above in `roots.json` / with memdump, check it reads
   242355937 for deck 1 in `20261127-230053` and the matching IDs in the other
   recordings (look the path from step 1 up with pyrekordbox to get the expected
   ID). If proven, pin it and write "C3: read the ID directly" under C3.
If step 2 finds nothing after the vtable and Ghidra routes: write UNKNOWN for the
static clue with what you tried, keep the recording evidence, tick the task.

  DB cross-check done (2026-11-28, read-only copy of the library DB, key +
  `PRAGMA cipher_compatibility = 4` from `node/index.js`, table
  `djmdContent`): the step 1 path `D:/Songs/songs/Warmup/Marianela (Que
  Pasa) (Intro Clean)-5A-124.mp3` is ID **242355937** - exactly what both
  candidate fields read in memory; the other two loads are 24799599
  (Tarkan - Şımarık (JONVS Remix).mp3) and 143029390 (Can We Feel It
  (Extended Mix).flac). Step 4's expected IDs are these; only the static
  clue is still owed.

Done 2026-11-28 (offline: recordings + static exe; rekordbox not started).

Step 1 - walk outputs (`py tools/memdump.py work/rec/<rec> walk
"deck1.state(iface+0x120)" 0x30 0x130`, same for deck2):

```
== 20261127-224157 deck1
deck1.state(iface+0x120)     0x1d6e291eba0  .?AVDjPlayerState@rbxfrm@@
  [+0x30  ] -> 0x1d765a4a400  .?AVUiPlayer@djplay@@
  [+0x130 ] -> 0x1d76728a180  None
  as text: 'D:/Songs/songs/Warmup/Marianela (Que Pasa) (Intro Clean)-5A-124.mp3'
== 20261127-224157 deck2   [+0x30] -> None   (raw bytes at state+0x30: 00*8)
== 20261127-230053 deck1   identical to 224157 deck1 (same process, Marianela last)
== 20261127-230053 deck2   [+0x30] -> None
== 20261127-232537-replay deck1/deck2  [+0x30] -> None
```

Deviation from step 1 as written: deck 2 was never loaded in any recording
(the manual session's first track load, 22:56:53, is the deck1.track step; the
replay session had no load step, rekordbox having restarted before it), and
both manual recordings are the same process ending with Marianela on deck 1,
so "two recordings with different deck 1 tracks" is not obtainable from
final.bin. Behaviour clues used instead: (a) every unloaded deck has
`state+0x30 == 0` and the loaded one resolves to the path text; (b) the empty
decks' UiPlayer `+0x130` points at the exe's static empty string
(base+0x5ed4a08, `rb.cstr` -> `''`) while the loaded deck holds the path;
(c) R3 already showed the fields follow three different track loads.

Step 2 - static clues. Process base 0x7ff7b62c0000 (state vptr VA
0x7ff7bbb6cc60 - DjPlayerState vtable RVA 0x58acc60).
- `+0x30` object: vptr VA 0x7ff7ba1512c8 -> RVA 0x3e912c8;
  `rb.vt_owner(0x3e912c8)` = `.?AVUiPlayer@djplay@@` (COL offset 1008).
  UiPlayer ctor installs that vtable at UiPlayer+0x3f0:
  `0x25e8e92: lea rax, [rip + 0x18a842f]` / `0x25e8e99: mov qword ptr [r14 + 0x3f0], rax`;
  its deleting-dtor thunk adjusts back: `0x26098d0: sub rcx, 0x3f0` /
  `0x26098d7: jmp 0x2609a50`. So the object at state+0x30 is the UiPlayer base
  sub-object at UiPlayer+0x3f0, and `+0x130` (sub-relative) = complete +0x520.
- Path field: `UiPlayer::loadSongFile(unsigned long long* MovableItemBasicInfo,
  eLoadType, bool, int, int)` located via the RTTI local class GainInfo inside
  loadSongFile (TD RVA 0x5f806f0 -> COL 0x59c7e88 -> vtable 0x3e9b4b0 -> sole
  code ref 0x2635bf8 in 0x26355f0-0x263673b). Prologue `0x2635627: mov rdi, rcx`
  (this). Writes the path: `0x2635872: lea rcx, [rdi + 0x520]` +
  `0x263587c: call 0x2b56a00` (String::operator=); then checks its extension
  against literals "dat" (0x3e98b74) / "xml" (0x3e98b78):
  `0x263608f: lea rcx, [rdi + 0x520]`, `0x2636122: lea rdx, [rdi + 0x520]`.
  Ctor constructs the member: `0x25e8f93: lea rcx, [r14 + 0x520]` +
  `0x25e8f9d: call 0x2b56b90` (String copy ctor).
- PlayHistoryManager hop: UiPlayer code `0x25ebade: mov rdi, rcx`,
  `0x25ebbc1: call 0x263fd80` (PH ctor, `0x263fda3: mov qword ptr [rdi], rax`
  installs vtable 0x3e9e350 = `.?AVPlayHistoryManager@UiPlayer@djplay@@`),
  store `0x25ebc0b: mov qword ptr [rdi + 0x5c8], rax` (complete +0x5c8 =
  sub +0x1d8).
- Content ID: PH ctor `0x263fda6: xor eax, eax` / `0x263fda8: mov qword ptr
  [rdi + 0x2c], rax`; PH vtable slot-1 method 0x263fe40 reads it as u32:
  `0x263fe6e: cmp dword ptr [rbx + 0x2c], 0`, `0x263fe7f: mov edx, dword ptr
  [rbx + 0x2c]`, clears `0x263fe8c: mov qword ptr [rbx + 0x2c], rax`.

Step 3+4 - pinned in `src/offsets.h`, one value per commit, all with
`check_offsets.py` 0 failures and `check_evidence.py` PASS:
`kPlayerStateUiPlayer = 0x30` (f33961c), `kUiPlayerPath = 0x130` (5d2ae57),
`kUiPlayerPlayHistory = 0x1d8` (76b5c3f), `kPlayHistoryContentId = 0x2c`
(534b85b). Note `kUiPlayerPath`/`kUiPlayerPlayHistory` are relative to the
object at state+0x30 (the UiPlayer+0x3f0 sub-object), as the chain uses it.

Step 4 content-ID reads (memdump, u32):
```
20261127-224157 | ui 0x1d765a4a400 PH 0x1d7655b38a0 id= 242355937 | DJPA 0x1d76112ff10 id= 242355937
20261127-230053 | ui 0x1d765a4a400 PH 0x1d7655b38a0 id= 242355937 | DJPA 0x1d76112ff10 id= 242355937
20261127-232537-replay | state+0x30 = 0 (no loaded track)
```
Both manual recordings are the same process, so the per-load variation comes
from R3's live reads (24799599 / 143029390 / 242355937, DB-verified). The
PlayHistoryManager chain was pinned (shorter, reuses the UiPlayer hop);
DJPlayerAccess+0x58 stays unpinned as the backup.

### B6 Mixer: channel fader, trim, EQ hi/mid/lo, CFX, crossfader  — OFFLINE
- [x] done
Done through task R2 of `.hermes/plans/2026-11-27_memory-recording.md` (offline,
from the recordings). Tick B6 when R2 there is ticked, copying its result lines
here. If R2 is not ticked yet, do R2 now (it is the same work), then tick both.

Done 2026-11-28: R2 is ticked there (plan commit 3c0bb68, offset commits
0f4a627..628de1f). Its result lines, copied verbatim - pinned in
`src/offsets.h`:

| control | owner class (vtable RVA) | field | type |
|---|---|---|---|
| deck 1/2 HI | EqControlComp (`kRvaEqControlCompVtbl = 0x3aa6fb0`) | `+0x270` | double 0..1, ctor 0.5 |
| deck 1/2 MID | EqControlComp | `+0x278` | double 0..1, ctor 0.5 |
| deck 1/2 LOW | EqControlComp | `+0x280` | double 0..1, ctor 0.5 |
| deck 1/2 TRIM | MixerControlComp (`kRvaMixerControlCompVtbl = 0x3aa7240`) | `+0x260` | double 0..1, ctor 0.5 |
| deck 1 CFX | RbxCfxControlBehavior (`kRvaCfxControlBehaviorVtbl = 0x3a231d8`) | `+0xd8` | float 0..1, ctor 0.5 |
| deck 2 CFX | same object | `+0xdc` | float 0..1, ctor 0.5 |
| crossfader | CrossFaderComp (`kRvaCrossFaderCompVtbl = 0x3aa7ab0`) | `+0x2d8` | double 0..1, ctor 0.5 |
| deck 1/2 fader | ChannelFaderComp (`kRvaChannelFaderCompVtbl = 0x3aa7638`) | `+0x238` | double 0..1, ctor 0.0 |

Second clue (R2, verbatim): `rb.vt_owner` on each vtable RVA ->
`0x3aa6fb0 (61501360, 0, '.?AVEqControlComp@@')`,
`0x3aa7240 (61502016, 0, '.?AVMixerControlComp@@')`,
`0x3aa7638 (61503032, 0, '.?AVChannelFaderComp@@')`,
`0x3aa7ab0 (61504176, 0, '.?AVCrossFaderComp@@')`,
`0x3a231d8 (60961240, 0, '.?AVRbxCfxControlBehavior@effectGui@@')`; the static
write is each class's own ctor (full `rb.dis` blocks under R2 and in
`work/r2final.txt`, e.g. `0x18ebca0: mov qword ptr [rsi + 0x270], rax` for HI,
`0x18ecf90: mov qword ptr [rdi + 0x260], rax` for TRIM,
`0x17332a9: mov dword ptr [rsi + 0xd8], 0x3f000000` for CFX deck 1,
`0x18f08d2: mov qword ptr [r12 + 0x2d8], rax` for the crossfader,
`0x18ef590: mov qword ptr [rdi + 0x238], r14` for the fader). Full memcorr
top-hit lines for both recordings are verbatim under R2.

Deviations carried from R2: CFX is ONE `RbxCfxControlBehavior` object serving
both decks (adjacent floats `+0xd8`/`+0xdc`); CrossFaderComp and
RbxCfxControlBehavior are singletons; the channel fader is pinned from the
replay recording only (the manual run's MID holds drift past the
constant-within-hold filter); deck 1 TRIM passes only in the replay recording.

Commit/checker record (R2): `0f4a627` HI, `7b9914b` MID, `c871a90` LOW,
`9f9abc7` TRIM, `8b47d6a` CFX (both decks), `9d87f71` crossfader, `628de1f`
fader; after each `src\build.bat` was clean, `py tools/check_offsets.py`
printed `checks failed: 0` (the five new `kRva*Vtbl` anchors PASS with COL
offset 0x0) and `py tools/check_evidence.py HEAD~1..HEAD` passed.

## Phase C: StemMixer publishes (static build; the live check is in the LIVE batch)

### C1 Mapping for `src/deckstate.h`
- [x] done
`src/deckstate.h` already exists (written 2026-11-28 from "Target design": the
layout, `kDsValid*` bits, `static_assert` sizes 80/344, checked with MSVC; do not
change the layout without bumping `kDeckStateVersion` and updating
`tools/deckstate_mock.py`). Include it in `src/stemmixer.cpp`, create the mapping
(`CreateFileMappingW(INVALID_HANDLE_VALUE, …, PAGE_READWRITE, 0,
kDeckStateMappingSize, kDeckStateMappingName)` + `MapViewOfFile`) in `UiThread`
after `InstallHooks`, write magic/version, log `deck state: shared memory ready`
or the `GetLastError()` on failure. `src\build.bat` must build with no warnings.

Done 2026-11-28 (commit d2708b2). `#include "deckstate.h"` after `offsets.h`;
new section `// ---- deck state (reader)` (globals `g_deckStateMapping`,
`g_deckState`, `CreateDeckStateMapping()` with `CreateFileMappingW`
(PAGE_READWRITE, `kDeckStateMappingSize`, `kDeckStateMappingName`) +
`MapViewOfFile`, zeroing the block and writing magic/version, each failure path
logging `GetLastError()` and leaving the feature off without disabling the
rest); called as the first statement of `UiThread`, which `DllMain` only spawns
after `InstallHooks()` returns true.

Evidence (2026-11-28):
- `cmd /c src\build.bat` -> `stemmixer.cpp` / `Creating library ..\build\version.lib
  and object ..\build\version.exp`, exit 0, no warnings.
- `py tools/check_offsets.py` -> `checks failed: 0` (no offsets touched).
- `py tools/check_evidence.py HEAD~1..HEAD` ->
  `PASS d2708b2  DeckState: create the Local\StemMixerDeckState mapping at startup  (0 ok, 0 wrong)` /
  `evidence: 0 commit(s) failed` (no new RVA/field value in this commit).
- Layout contract holds against the mock reader, which checks its own ctypes
  copy: `py tools/deckstate_mock.py` ->
  `layout: ctypes 344/80, deckstate.h 344/80 -> OK`.
- Not live-checked (creating the mapping needs the DLL loaded in rekordbox):
  the `deck state: shared memory ready` log line is L2's first check.

### C2 `DeckStateThread`
- [x] done
5 ms loop; for each deck (use the same graph walk as `PollTrackChanges`) fill the
fields found in B2–B6 with `SafeRead`; set the `valid` bit only when the read
succeeded and the offset's byte check at startup passed. Stems from the existing
level array (`kIsoSteps` scale → 0..1). Seqlock as specified. Stop the thread at
`DLL_PROCESS_DETACH` (flag + join with timeout, never TerminateThread).
Offline check: build clean; walk every chain the thread uses through
`tools/memdump.py` on the replay recording and write the values it would publish.

Evidence (2026-11-28):
- `cmd /c src\build.bat` -> `stemmixer.cpp` / `Creating library ..\build\version.lib
  and object ..\build\version.exp`, exit 0, no warnings.
- `py tools/check_offsets.py` -> `checks failed: 0` (C2 adds no offsets).
- `py tools/check_evidence.py HEAD~1..HEAD` ->
  `PASS 11e16b9  DeckState: publish deck fields from a 5 ms reader thread  (3 ok, 0 wrong)` /
  `evidence: 0 commit(s) failed`.
- Layout contract still holds: `py tools/deckstate_mock.py` ->
  `layout: ctypes 344/80, deckstate.h 344/80 -> OK`.
- Every chain the thread walks replayed offline by `py work/c2_pub.py <rec>`,
  which resolves the targets with exactly the rule the DLL uses:

  ```
  work/rec/20261127-232537-replay
  panel = 0x24dc5444980 (21 children)
  targets eq=['0x24d90fb8ca0', '0x24d90fb6fc0', '0x24d90fb7260', '0x24d90fb7f80']
          trim=['0x24df1166d10', '0x24df116f410', '0x24df1170f90', '0x24df116c710']
          fader=['0x24d903a5ea0', '0x24d903a65c0', '0x24d903a9c60', '0x24d903a9540'] xfade=0x24dc6e08a50
  deck 1 pos=0.000000 bpm=0.000000 pitch=0.0000 playing=0 fader=1.000000 trim=0.468718 eqHi=0.500031 eqMid=0.500031 eqLow=0.500031 stems=0.5019608 x4 valid=0x7e7
  deck 2 pos=0.000000 bpm=0.000000 pitch=0.0000 playing=0 fader=1.000000 trim=0.494537 eqHi=0.500031 eqMid=0.500031 eqLow=0.500031 stems=0.5019608 x4 valid=0x7e7
  deck 3 pos=0.000000 bpm=0.000000 pitch=0.0000 playing=0 fader=1.000000 trim=0.500000 eqHi=0.500000 eqMid=0.500000 eqLow=0.500000 stems=0.5019608 x4 valid=0x7e7
  deck 4 pos=0.000000 bpm=0.000000 pitch=0.0000 playing=0 fader=1.000000 trim=0.500000 eqHi=0.500000 eqMid=0.500000 eqLow=0.500000 stems=0.5019608 x4 valid=0x7e7
  crossfader=0.500030519 deckCount=4 validGlobal=0x1
  ```

  ```
  work/rec/20261127-230053
  panel = 0x1d75f304730 (21 children)
  targets eq=['0x1d737834770', '0x1d7378359d0', '0x1d737834a10', '0x1d737834cb0']
          trim=['0x1d77538c210', '0x1d775389a10', '0x1d775387210', '0x1d77538fb90']
          fader=['0x1d72a199da0', '0x1d72a198aa0', '0x1d72a19cac0', '0x1d72a197540'] xfade=0x1d760cf0190
  deck 1 pos=0.204989 bpm=124.031008 pitch=0.0000 playing=0 fader=1.000000 trim=0.466703 eqHi=0.500031 eqMid=0.500031 eqLow=0.500031 stems=0.5019608 x4 valid=0x7e7
  deck 2 pos=0.000000 bpm=0.000000 pitch=0.0000 playing=0 fader=1.000000 trim=0.494537 eqHi=0.500031 eqMid=0.500031 eqLow=0.500031 stems=0.5019608 x4 valid=0x7e7
  crossfader=0.478788989 deckCount=4 validGlobal=0x1
  ```

  (the second block is abridged to the decks that differ; decks 3/4 read the
  same as in the replay recording). `valid=0x7e7` = position, bpm, pitch,
  playing, fader, trim, eqHi, eqMid, eqLow, stems, with contentId and cfx
  clear. The replay recording's `final.bin` has all four decks empty (no
  `UiPlayer` at `*(state + 0x30)`), so the non-zero deck values come from
  `20261127-230053`, whose deck 1 path is
  `D:/Songs/songs/Warmup/Marianela (Que Pasa) (Intro Clean)-5A-124.mp3`.
- Deck-chain hops read in the replay recording: deck 1
  `iface=0x24d087bbfe8 beh=0x24d906b6030 state=0x24d9025d8e0`, deck 2
  `0x24d087bc348 / 0x24d906b5a90 / 0x24d9025df00`, deck 3
  `0x24d087bebc8 / 0x24d906b5c70 / 0x24d9025c680`, deck 4
  `0x24d087bdae8 / 0x24d906b47d0 / 0x24d9025d480`.
- Not live-checked: the LIVE batch is disabled, so the
  `deck state: writer thread running` line and the published values against a
  running rekordbox are L2's to verify.

Deviation (2026-11-28):
- The design forbids the writer thread from touching HWNDs, but the B6 mixer
  values live in JUCE components reachable only through the main window's peer
  (`GetWindowLongPtrW(g_owner, juce_layout::kPeerFromHwnd)`). So `UiThread`
  resolves them in `RefreshMixerTargets()` on its existing 250 ms `WM_TIMER`
  tick and caches them in `g_mixer`; `DeckStateThread` only `SafeRead`s the
  cache and re-checks every component's class vtable before each read, so a
  rebuilt mixer makes those fields invalid rather than publishing garbage.
  Vtable-at-column-offset-0 was confirmed for all five classes with
  `rb.vtables_for` (`MixerControlPanel 0x3aa80f8`, `MixerControlComp 0x3aa7240`,
  `EqControlComp 0x3aa6fb0`, `ChannelFaderComp 0x3aa7638`, `CrossFaderComp 0x3aa7ab0`
  - all col 0), which is what makes `Vtbl(obj) == g_base + kRva…Vtbl` a valid
  identity test.
- ChannelFaderComp -> deck mapping: the panel's direct children are in deck
  order, `MixerControlComp`, its `LevelMeter`, then that deck's
  `ChannelFaderComp`. Recorded order under the panel in
  `work/rec/20261127-232537-replay` (21 children): `0 MicControlComp`,
  `1 MicConsole`, `2 HeadPhoneControlComp`, `3 MixerControlComp (688,26 36x157)`,
  `4 LevelMeter@djplay`, `5 ChannelFaderComp (694,186 24x56)`,
  `6 CustomTextButton PartIsoBtn0`, then the same four-tuple for decks 2-4
  (decks 3/4 at `0,0 0x0`, hidden), `19 CrossFaderComp (644,281 254x30)`,
  `20 CrossFaderCurveComp`. The deck index comes from the channel's child named
  `PartIsoControlComp<N>`, the same identification `FindMixerSlots` uses.
  `EqControlComp` is a direct child of the channel, a sibling of
  `PartIsoControlComp<N>`. Verified identical in both recordings.
- `cfx` and `kDsValidCfx` stay clear. `RbxCfxControlBehavior` is not reachable
  from the mixer panel: a full holder scan of the replay recording
  (`work/c2_find.py 0x24da3422ce0`) finds only effectGui objects
  (`MultiCfxComponent`, `CFXPanel`, `MultiCfxPanel`, `SingleCfxPanel`,
  `CFXSelectorComponent`, `RbxCFXDeviceComponent`, `juce::SimpleValueSource`),
  none inside the panel's subtree, and statically the only call of its ctor
  `0x175676d: call 0x1733020` stores the result into an owner member
  (`0x1756777: mov rcx, qword ptr [rsi + 0x168]`,
  `0x175677e: mov qword ptr [rsi + 0x168], rax`), which gives no global anchor.
  Pinning it would mean new field offsets on effectGui classes B never pinned,
  so it is left invalid rather than guessed; the reader sees the bit clear.
- `contentId` is left to C3, which owns it (no-DB branch, per the note under C3).
- The seqlock counter sits between `deckCount` and `deck[0]` in the block, so
  the snapshot is copied in three parts around it rather than with one `memcpy`
  of the whole struct, which would have overwritten the odd sequence number.

### C3 contentId
- [x] done
If B5 step 4 pinned a direct content ID field: read it in `DeckStateThread`
(no DB). Otherwise: on path change post `StemMixerDeckContent` to `g_owner`;
`OwnerProc` runs the `QueryFirstInt` lookup (master.db `FolderPath` uses forward
slashes; escape `'`) and stores the ID; log `deck N: content id <id>`; a post lost
during the `FollowOwnerWindow` switch must be retried on the next 250 ms tick.
Build clean.

  Note (2026-11-28, R3 closed): the content ID is PROVEN in the recording -
  `UiPlayer::PlayHistoryManager +0x2c` (u32) and
  `djmonitor::DJStatusSender::DJPlayerAccess +0x58` (u32) both read
  24799599 / 143029390 / 242355937 for the three deck 1 loads in
  `work/rec/20261127-230053` (full evidence under R3 of the memory-recording
  plan). All three IDs DB-verified 2026-11-28 against the decrypted
  `master.db` (`djmdContent.ID` <-> `FolderPath`, key + cipher 4 from
  `node/index.js`). Once B5 step 4 pins one of them (the static clue is
  still owed), take the no-DB branch; until then use the DB lookup.

  C3: read the ID directly (2026-11-28, B5 done): B5 step 4 pinned
  `kUiPlayerPlayHistory = 0x1d8` + `kPlayHistoryContentId = 0x2c`
  (`kPlayerStateUiPlayer = 0x30` from the path chain), with static clues -
  so C3 takes the no-DB branch in `DeckStateThread`.

Done 2026-11-28 (commit ba008c3, no-DB branch). `PublishDeckState` now walks
`iface + kIfacePlayerState` -> `+ kPlayerStateUiPlayer` -> `+ kUiPlayerPlayHistory`
-> `+ kPlayHistoryContentId` (u32) with `SafeRead` only, next to the playing-flag
read that already starts from the same `DjPlayerState`. No `StemMixerDeckContent`
message, no `QueryFirstInt`, no path comparison: none of that is needed once the
ID is in memory, and the writer thread stays free of DB work and HWNDs.
Deviation from the task text: no `deck N: content id <id>` log line. That line
belongs to the DB branch; the writer thread must not call `Log()` at all (C2's
comment: `DllMain`'s detach holds the loader lock while it joins this thread and
`Log` takes the heap), and the value is published every 5 ms, so there is no
one-shot moment to log. L2 checks the published ID instead.

Decision: the `kDsValidContentId` bit is set only on a **non-zero** ID. An empty
deck has `state+0x30 == 0` (B5) and `PlayHistoryManager` zeroes the field while
it clears the loaded track (0x263fe8c: mov qword ptr [rbx + 0x2c], rax), so 0 is
"nothing loaded", not an answer; publishing it as valid would make readers see a
deck flip to track 0 mid-load.

Evidence (2026-11-28, offline: recordings + exe, rekordbox not started):
- No new offsets: the chain is B5's `kPlayerStateUiPlayer`/`kUiPlayerPlayHistory`/
  `kPlayHistoryContentId`, so no `check_evidence` value was re-derived. The
  instructions the comment cites were re-read from the exe before quoting:
  ```
  0x263fda6: xor eax, eax
  0x263fda8: mov qword ptr [rdi + 0x2c], rax
  0x263fe6e: cmp dword ptr [rbx + 0x2c], 0
  0x263fe7f: mov edx, dword ptr [rbx + 0x2c]
  0x263fe8c: mov qword ptr [rbx + 0x2c], rax
  0x25ebc0b: mov qword ptr [rdi + 0x5c8], rax
  ```
- Offline replay of the exact chain the thread walks
  (`py work/c3_cid.py`, walks `deck<N>.iface` -> 0x120 -> 0x30 -> 0x1d8 -> +0x2c
  in every recording that still has `final.bin`):
  ```
  == work\rec\20261127-224157
    deck 1 ui=0x1d765a4a400 .?AVUiPlayer@djplay@@ ph=0x1d7655b38a0 cid=242355937 path='D:/Songs/songs/Warmup/Marianela (Que Pasa) (Intro Clean)-5A-124.mp3'
    deck 2 state=0x1d72a464760 ui=None (no track loaded)
    deck 3 state=0x1d72a4643e0 ui=None (no track loaded)
    deck 4 state=0x1d72a463880 ui=None (no track loaded)
  == work\rec\20261127-230053
    deck 1 ui=0x1d765a4a400 .?AVUiPlayer@djplay@@ ph=0x1d7655b38a0 cid=242355937 path='D:/Songs/songs/Warmup/Marianela (Que Pasa) (Intro Clean)-5A-124.mp3'
    deck 2 state=0x1d72a464760 ui=None (no track loaded)
    deck 3 state=0x1d72a4643e0 ui=None (no track loaded)
    deck 4 state=0x1d72a463880 ui=None (no track loaded)
  == work\rec\20261127-232537-replay
    deck 1 state=0x24d9025d8e0 ui=None (no track loaded)
    deck 2 state=0x24d9025df00 ui=None (no track loaded)
    deck 3 state=0x24d9025c680 ui=None (no track loaded)
    deck 4 state=0x24d9025d480 ui=None (no track loaded)
  ```
  242355937 is the DB-verified ID of that path (B5 step 1/4 cross-check), so the
  chain published by the thread returns the right ID for a loaded deck and the
  invalid bit for an empty one. Both manual recordings are the same process, so
  per-load variation is not in `final.bin`; R3's live reads (24799599 /
  143029390 / 242355937) cover it.
- Second clue (object identity, `py work/c3_vt.py work/rec/20261127-230053
  0x7ff7b62c0000`, i.e. the vtable each dereferenced pointer carries):
  ```
  deck 1 ui=0x1d765a4a400 vtbl rva 0x3e912c8 -> (65606344, 0, '.?AVUiPlayer@djplay@@')
  deck 1 ph=0x1d7655b38a0 vtbl rva 0x3e9e350 -> (65659728, 0, '.?AVPlayHistoryManager@UiPlayer@djplay@@')
  ```
  (65606344 = 0x3e912c8, 65659728 = 0x3e9e350 - the two vtables B5 pinned.)
- `cmd /c src\build.bat` -> `stemmixer.cpp` / `Creating library ..\build\version.lib
  and object ..\build\version.exp`, exit 0, no warnings.
- `py tools/check_offsets.py` -> `checks failed: 0` (no offsets touched).
- `py tools/check_evidence.py HEAD~1..HEAD` ->
  `PASS ba008c3  DeckState: publish the loaded track's content ID from memory  (4 ok, 0 wrong)` /
  `evidence: 0 commit(s) failed`.
- `py tools/deckstate_mock.py` -> `layout: ctypes 344/80, deckstate.h 344/80 -> OK`
  (layout untouched).
- Not live-checked (LIVE batch disabled): that the field follows a real track
  load in a running rekordbox is L2's check (content IDs 242355937 / 122197998).

### C4 `tools/deckstate.py`
- [x] done
Reader for the mapping (ctypes `OpenFileMappingW` + seqlock copy; reuse the
`DeckStateBlock` ctypes struct from `tools/deckstate_mock.py`), prints one line
per deck (`--watch` repeats every 200 ms). Offline check: run
`py tools/deckstate_mock.py 10` in one shell and `py tools/deckstate.py` in
another: deck 1 position grows, content IDs 242355937 / 122197998.

Done 2026-11-28 (offline: mock publisher only, rekordbox not started).

`tools/deckstate.py`: `OpenFileMappingW(FILE_MAP_READ)` + `MapViewOfFile` on the
name parsed out of `src/deckstate.h` (`kDeckStateMappingName`, C escapes
resolved), then the seqlock copy of deckstate.h - read `seq`, retry while odd,
`memmove` the block, retry unless `seq` is unchanged afterwards. The ctypes
struct, `magic`/`version` and the `kDsValid*` bits are imported from
`tools/deckstate_mock.py` (`DeckState`, `DeckStateBlock`, `header`), which reads
them out of the header, so this reader cannot drift from it. A field whose valid
bit is clear prints `-`; output is one line per deck under a
`decks=/crossfader=/validGlobal=` header line. Flags: `--watch` (200 ms repeat,
Ctrl+C ends), `--all` (all four decks, not just the first `deckCount`).

Offline check - `py tools/deckstate_mock.py 8` in one shell, the reader twice in
another (run from the repo root, like every tool here):

```
decks=2 crossfader=0.8565 validGlobal=0x1
  deck 1 pos=16.469 bpm=124.000 pitch=+0.000 play=1 id=242355937 fader=1.000 trim=0.500 eq=0.985/0.500/0.015 cfx=0.500 stems=0.502,0.502,0.502,0.502 valid=0xfff
  deck 2 pos=3.000 bpm=130.000 pitch=+0.000 play=0 id=122197998 fader=1.000 trim=0.500 eq=0.865/0.500/0.135 cfx=0.500 stems=0.502,0.502,0.502,0.502 valid=0xfff
decks=2 crossfader=0.9680 validGlobal=0x1
  deck 1 pos=18.557 bpm=124.000 pitch=+0.000 play=1 id=242355937 fader=1.000 trim=0.500 eq=0.951/0.500/0.049 cfx=0.500 stems=0.502,0.502,0.502,0.502 valid=0xfff
  deck 2 pos=3.000 bpm=130.000 pitch=+0.000 play=0 id=122197998 fader=1.000 trim=0.500 eq=0.561/0.500/0.439 cfx=0.500 stems=0.502,0.502,0.502,0.502 valid=0xfff
```

Deck 1's position grew 16.469 -> 18.557 (+2.088 over the 2 s sleep plus the two
process starts, i.e. 1 s/s), deck 2 stayed paused at 3.000, content IDs are
242355937 (Marianela) and 122197998 (Control), and every snapshot was internally
consistent (no half-written deck).

Other paths, verbatim:

```
$ py tools/deckstate.py --all            (mock running, decks 3/4 never written)
  deck 3 pos=- bpm=- pitch=- play=- id=- fader=- trim=- eq=-/-/- cfx=- stems=- valid=0x0
  deck 4 pos=- bpm=- pitch=- play=- id=- fader=- trim=- eq=-/-/- cfx=- stems=- valid=0x0

$ py tools/deckstate.py                  (no publisher)
Local\StemMixerDeckState not mapped (error 2): start rekordbox with StemMixer or tools/deckstate_mock.py
                                             -> exit code 1
$ py tools/deckstate.py --watch          (started before the mock, then it appeared)
Local\StemMixerDeckState not mapped (error 2): waiting for a publisher
decks=2 crossfader=0.5011 validGlobal=0x1
  deck 1 pos=12.511 ...
```

- `py tools/deckstate_mock.py --check` -> `layout: ctypes 344/80, deckstate.h 344/80 -> OK`
- `py tools/check_offsets.py` -> `checks failed: 0` (no offsets touched)
- `cmd /c src\build.bat` not run: no `src/` file changed.
- Not live-checked (LIVE batch disabled): reading the block written by the real
  `DeckStateThread` is L2's check with `--watch`.
- Behaviour note for L2: a reader holds a handle to the mapping, so while a
  `--watch` runs the block survives the publisher's exit and its values simply
  freeze; the reader cannot tell a dead publisher from an idle one (the block
  carries no heartbeat - the seqlock only counts writes).

## Phase D: Node package on the shared memory (offline, with the mock)

### D1 Addon reads the mapping
- [x] done
`node/rekordbox-reader.cpp`: replace `LoadLibrary(reader.dll)`/`getData` with
`OpenFileMappingW(FILE_MAP_READ, …, kDeckStateMappingName)` + seqlock copy
(retry open every 1 s while it is missing → empty array to JS, as today). Include
`../src/deckstate.h` via `binding.gyp` `include_dirs`. Keep the 2 ms poll and
change detection. `git rm node/reader.dll`; `node/index.js` exports unchanged.

Done 2026-11-28 (commit 884b860, offline: mock publisher only, rekordbox not
started). The addon now includes `src/deckstate.h` (`binding.gyp`
`include_dirs: [..., "../src"]`), copies the block with the deckstate.h
seqlock (`seq` odd → retry; copy; retry unless `seq` unchanged; then check
magic/version), and keeps the 16-value `trackChanges` contract from
`deck[0..1]`: fader, positionSec, bpm, playing, contentId, eqLow/Mid/Hi.
`node/index.js` untouched.

Deviation (needed for correctness): the mapping is opened and closed on every
2 ms poll instead of once. A held handle keeps the mapping object alive after
StemMixer exits (C4's behaviour note), so a cached handle would publish the
frozen block forever and never see a restarted rekordbox. While the open
fails, the reader retries once a second and reports the empty array to JS
exactly once per gone→present transition.

Evidence (2026-11-28):
- `git rm node/reader.dll` -> `rm 'node/reader.dll'` (in commit 884b860).
- `cd node && npm run configure && npm run build` and a full
  `npx node-gyp rebuild` -> `rekordbox-reader.vcxproj ->
  D:\Code\rekordbox-reverse-engineering\node\build\Release\\rekordbox-reader.node`
  / `gyp info ok`; the only warning is `v8-internal.h(174,18): warning C4018`
  inside node's own headers, instantiated by the same `Integer::New(uint32_t)`
  call the old code had. (First build attempt failed with `LNK1318
  Unexpected PDB error` from PDBs the aborted runs left in `build/`; after
  deleting them the link is clean.)
- Offline check `py tools/deckstate_mock.py 12` + `node work/d1_check.js 8000`
  (work script: prints each distinct callback once a second):
  ```
  t=1ms cb#1 d1 pos=13.577 play=true id=242355937 fader=1 eq=0.32436779141426086,0.5,0.6756321787834167 | d2 pos=3.000 play=false id=122197998
  t=1023ms cb#67 d1 pos=14.602 play=true id=242355937 fader=1 eq=0.17768746614456177,0.5,0.8223125338554382 | d2 pos=3.000 play=false id=122197998
  t=7064ms cb#455 d1 pos=20.644 play=true id=242355937 fader=1 eq=0.29302236437797546,0.5,0.7069776654243469 | d2 pos=3.000 play=false id=122197998
  total callbacks: 515
  ```
  deck 1 position grew 13.577 -> 20.644 over 7.06 s (1.001 s/s), deck 2
  stayed paused at 3.000, content IDs 242355937 / 122197998 (the mock's
  Marianela/Control), playing flag and EQ values flow.
- No publisher: `node work/d1_check.js 4000` -> `t=0ms cb#1 empty array (no
  publisher)` / `total callbacks: 1` (empty once, not per retry).
- Publisher appears and dies mid-run (consumer started 2 s before the mock,
  mock ran 4 s): `cb#1 empty`, `cb#2` with data at t=2018 ms (within the 1 s
  retry), data until the mock exits, `cb#257 empty array` at t=5991 ms - the
  per-poll re-open detects publisher death.
- `py tools/check_offsets.py` -> `checks failed: 0` (no offsets touched);
  `py tools/check_evidence.py HEAD~1..HEAD` ->
  `PASS 884b860  reader: read deck state from StemMixer's shared memory  (0 ok, 0 wrong)`.
- Docs: AGENTS.md `node/` bullet and the README "Node package (node/)"
  paragraph no longer claim a shipped `reader.dll` (README filled in fully in D3).
- Not live-checked (LIVE batch disabled): reading the block written by the
  real `DeckStateThread` through the addon is L3's check.

### D2 `trackState(cb)` + types
- [x] done
New export passing `{ deckCount, crossfader, decks: [{positionSec, bpm, …, valid}] }`;
add the types to `node/index.d.ts`; bump `node/package.json` to 2.0.0 (old 6.6.x
users must stay on 1.x). Map the 16 legacy indices from the new fields
(fader, position, bpm, playing, contentId, eqLow/Mid/Hi for decks 1–2).

Done 2026-11-28 (commit eaed890, offline: mock publisher only, rekordbox not
started). `trackState` shares the D1 reader thread/poll/retry machinery via a
`fullState` flag on `Work`; the callback receives
`{ deckCount, crossfader, validGlobal, decks: [4 x {positionSec, bpm,
pitchPercent, contentId, playing, fader, trim, eqHi, eqMid, eqLow, cfx,
stems[4], valid}] }`, or `null` while no publisher is present (`trackChanges`
keeps its empty-array contract). Deviation: added `validGlobal` to the object
for symmetry with the block layout and `tools/deckstate.py` output.
`index.js` re-exports both functions (module.exports of the addon is now an
object, not a bare function). No new offsets/slots/fields: everything comes
from `src/deckstate.h` (D1), so no `0x<rva>:` evidence lines apply.
- Build: `cd node && npm run configure && npm run build` (after deleting stale
  `node/build/Release` - first attempt hit `LNK1318`-family `LNK1103 debugging
  information corrupt` from stale PDBs):
  ```
  > rekordbox-reader@2.0.0 build  ->  EXIT=0
  C:\Users\norbi\AppData\Local\node-gyp\Cache\24.22.3\include\node\v8-internal.h(174,18): warning C4018 ... (only warning, node's own header)
    rekordbox-reader.vcxproj -> D:\Code\rekordbox-reverse-engineering\node\build\Release\\rekordbox-reader.node
  gyp info ok
  ```
  The single C4018 is inside node's own headers (instantiated via
  `ReturnValue<T>::Set`), not our code; identical to the one D1 accepted.
- `work/d2_check.js` (scratch check script) exercises both exports; no
  publisher, `node work/d2_check.js 3000`:
  ```
  t=1ms state cb#1 null (no publisher)
  t=1ms changes cb#1 empty array (no publisher)
  total: state=1 changes=1
  ```
- With `py tools/deckstate_mock.py 8` (started 2 s before
  `node work/d2_check.js 7000`):
  ```
  t=1ms state cb#1 decks=2 xfade=0.7006 vg=0x1 d1 pos=14.564 bpm=124.000 pitch=0.0000 play=true id=242355937 fader=1.000 trim=0.500 eq=0.183/0.500/0.817 cfx=0.500 stems=0.502/0.502/0.502/0.502 valid=0xfff | d2 pos=3.000 bpm=130.000 pitch=0.0000 play=false id=122197998 ... valid=0xfff
  t=1ms changes cb#1 len=16 d1 pos=14.564 play=true id=242355937 | d2 pos=3.000 id=122197998
  t=5047ms state cb#327 ... d1 pos=19.613 ...
  t=5946ms changes cb#385 empty array (no publisher)
  t=5946ms state cb#385 null (no publisher)
  total: state=385 changes=385
  ```
  d1 position grew 14.564 -> 19.613 over 5.05 s (~1.0 s/s), ~65 state
  callbacks/s, publisher death detected once for both exports (re-run against
  the dead mapping: total 1/1 again, no repeat callbacks).
- `py tools/check_offsets.py` -> `checks failed: 0`;
  `py tools/check_evidence.py HEAD~1..HEAD` ->
  `PASS eaed890  reader: add trackState with the full deck-state block  (0 ok, 0 wrong)`.
- `tsc` was NOT run: TypeScript is not installed under `node/` and not on PATH,
  and installing it was not sanctioned for this task (`npx tsc` pulled the
  wrong `tsc@2.0.4` stub into the npx cache outside the repo; nothing was added
  to the repo). `index.d.ts` was verified by review only - plain interfaces and
  enums. D3's `npm install` can add the type-check.
- Not live-checked (LIVE batch disabled): L1/L3 will run this against the real
  StemMixer publisher.

### D3 Build + test script + docs
- [x] done
`cd node && npm install && npm run configure && npm run build` must succeed;
with `py tools/deckstate_mock.py 20` running, `node node/test.js` prints changes
for 10 s (deck 1 position growing, content ID 242355937). README "Node package
(node/)" section: install StemMixer first, then the yalc steps from
`legacy/6.6/readme.md`.

Done 2026-11-28 (commit a747905, offline: mock publisher only, rekordbox not
started). `node/test.js` rewritten: it requires `./index` (the old file
required the package by name, which only resolves after a yalc publish),
prints the latest `trackState` per-deck values once a second for 10 s
(`node node/test.js <seconds>` overrides), prints a waiting line while no
publisher is up, and ends with the last `trackChanges` array and the callback
counts. README "Node package (node/)": StemMixer installed first, build +
mock-test commands, yalc publish/add steps from `legacy/6.6/readme.md`, and a
`trackChanges`/`trackState`/`getSongByID` usage snippet.

Evidence (2026-11-28):
- `cd node && npm install` -> exit 0 (audit notices only);
  `npm run configure` -> `CONFIGURE_EXIT=0`; `npm run build` ->
  `BUILD_EXIT=0`, log:
  ```
  nothing.vcxproj -> D:\Code\rekordbox-reverse-engineering\node\build\Release\\nothing.lib
  rekordbox-reader.vcxproj -> D:\Code\rekordbox-reverse-engineering\node\build\Release\\rekordbox-reader.node
  gyp info ok
  ```
  `grep -i warning` of the build log -> no output (zero warnings, not even
  node's usual C4018 this time). `npm install` synced `package-lock.json`'s
  version field 1.6.0 -> 2.0.0 to match `package.json` (committed).
- `py tools/deckstate_mock.py 20` + `node node/test.js 12` (repo root),
  verbatim (abridged to the first, middle and last per-second lines):
  ```
  t=1.0s xfade=0.707 | d1 pos=14.631 bpm=124.00 play=1 id=242355937 fader=1.000 eq=0.174/0.500/0.826 | d2 pos=3.000 bpm=130.00 play=0 id=122197998 fader=1.000 eq=0.005/0.500/0.995
  t=5.0s xfade=0.972 | d1 pos=18.660 bpm=124.00 play=1 id=242355937 fader=1.000 eq=0.057/0.500/0.943 | d2 pos=3.000 bpm=130.00 play=0 id=122197998 fader=1.000 eq=0.456/0.500/0.544
  t=11.1s xfade=0.822 | d1 pos=24.711 bpm=124.00 play=1 id=242355937 fader=1.000 eq=0.900/0.500/0.100 | d2 pos=3.000 bpm=130.00 play=0 id=122197998 fader=1.000 eq=0.968/0.500/0.032
  last trackChanges: d1 pos=25.629 play=true id=242355937 | d2 pos=3.000 play=false id=122197998
  callbacks: trackChanges=774 trackState=774 over 12.002 s
  ```
  deck 1 position grew 14.631 -> 24.711 over 10.1 s (1.00 s/s), content IDs
  242355937 (Marianela) / 122197998 (Control), deck 2 paused at 3.000,
  ~65 callbacks/s on both exports.
- No publisher: `node node/test.js 3` ->
  ```
  t=1.0s waiting for a publisher (rekordbox + StemMixer or tools/deckstate_mock.py)
  t=2.0s waiting for a publisher (rekordbox + StemMixer or tools/deckstate_mock.py)
  callbacks: trackChanges=0 trackState=0 over 3.016 s
  ```
- `py tools/check_offsets.py` -> `checks failed: 0` (no offsets touched);
  `py tools/check_evidence.py HEAD~1..HEAD` ->
  `PASS a747905  reader: make test.js a runnable smoke test, document the package  (0 ok, 0 wrong)` /
  `evidence: 0 commit(s) failed`.
- `tsc` still not run: TypeScript is not a dependency of `node/` and `npm
  install` did not add one; `index.d.ts` unchanged since D2's review.
- Not live-checked (LIVE batch disabled): `node node/test.js` against the real
  StemMixer publisher is L3's check.

## LIVE batch (last; needs rekordbox, not a person)

LIVE batch: **disabled**
(While this line says disabled, do not start any task of this section: end the
run with `TASK DONE none (LIVE batch disabled)`. The user switches it to
enabled when the PC can stay awake.)

Run these only when every task above is ticked. One unattended session: rekordbox
is started/stopped only with `tools/live.ps1`, controls are moved with the MIDI
replay pipe (`[Midi] Replay=1` is set in the installed ini; send lines with
`tools/memrec.py`'s `PipeMover` or `open(r'\\.\pipe\StemMixerMidi', 'w')`, messages
from `py tools/memrec.py session --replay --list`), tracks are loaded with the L2
recipe of `.hermes/plans/2026-11-26_live-test-7-2-20.md` (Track A / Track B above).
The PC must stay awake and unlocked for ~30 min.

### L1 Every pinned chain after a restart (was R4 of the memory-recording plan)
- [ ] done
`tools/live.ps1 deploy` (new DLL), `start`, `gate` (must be clean: no
unexpected/disabled/failed). Load Track A on deck 1, Track B on deck 2. Walk
every chain pinned in B2–B6 with `mem.py`; then replay each mixer control to
MAX, MIN, MID (MIDI) and read the value after each: it must follow (1 / 0 / 0.5
or the control's own scale seen in R2). A chain that does not resolve or does not
follow is wrong: back to that task. Then delete `work/rec/*/final.bin` (copies of
rekordbox's memory) and tick R4 in the memory-recording plan too.

### L2 Publisher live
- [ ] done
`py tools/deckstate.py --watch` while: play/pause deck 1 by MIDI (`90 0B 7F`,
`90 0B 00`): position grows only while playing, playing flips; content IDs equal
242355937 / 122197998; fader/EQ/crossfader follow replayed MIDI. `gate` stays clean.

### L3 Node package live
- [ ] done
`node node/test.js` against the real StemMixer (rekordbox running, deck 1
playing by MIDI): position grows, values match `tools/deckstate.py`. Then stop
deck 1 (MIDI) and `tools/live.ps1 stop`.

## Phase E: HUMAN (not for Crush; no boxes, the loop only counts "- [ ]")
- mac: `mac/stemmixer.mm` publishing the same block (POSIX shm), separate plan.
- user: merge `merge-reader`, decide on archiving github rekordbox-reader.
