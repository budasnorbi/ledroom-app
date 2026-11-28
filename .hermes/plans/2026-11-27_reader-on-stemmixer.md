# Reader on StemMixer (rekordbox 7.2.20, Windows)

Run with (detached; watch with `tools\loop_status.ps1` or `py tools\crushwatch.py`):
`powershell -ExecutionPolicy Bypass -File tools\loop_start.ps1 -Plan .hermes\plans\2026-11-27_reader-on-stemmixer.md`
Evidence of ticked tasks: `.hermes/plans/evidence/2026-11-27_reader-on-stemmixer.md`
(read it only if your task names it).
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
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "A1 Flatten the repo").

### A2 Docs for the new layout
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "A2 Docs for the new layout").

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
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "B1 Write `tools/iplayer_slots.py`").

### B2 Playhead position (seconds)  — LIVE
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "B2 Playhead position (seconds)  — LIVE").

### B3 Playing flag  — LIVE
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "B3 Playing flag  — LIVE").

### B4 BPM and pitch  — LIVE
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "B4 BPM and pitch  — LIVE").

### B5 Loaded file path (and content ID)  — OFFLINE
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "B5 Loaded file path (and content ID)  — OFFLINE").

### B6 Mixer: channel fader, trim, EQ hi/mid/lo, CFX, crossfader  — OFFLINE
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "B6 Mixer: channel fader, trim, EQ hi/mid/lo, CFX, crossfader  — OFFLINE").

## Phase C: StemMixer publishes (static build; the live check is in the LIVE batch)

### C1 Mapping for `src/deckstate.h`
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "C1 Mapping for `src/deckstate.h`").

### C2 `DeckStateThread`
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "C2 `DeckStateThread`").

### C3 contentId
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "C3 contentId").

### C4 `tools/deckstate.py`
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "C4 `tools/deckstate.py`").

## Phase D: Node package on the shared memory (offline, with the mock)

### D1 Addon reads the mapping
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "D1 Addon reads the mapping").

### D2 `trackState(cb)` + types
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "D2 `trackState(cb)` + types").

### D3 Build + test script + docs
- [x] done
Evidence: `evidence/2026-11-27_reader-on-stemmixer.md` (section "D3 Build + test script + docs").

## LIVE batch (last; needs rekordbox, not a person)

LIVE batch: **enabled**
(While this line says disabled, do not start any task of this section: end the
run with `TASK DONE none (LIVE batch disabled)`. The user switches it to
enabled when the PC can stay awake.)

Run these only when every task above is ticked. rekordbox is started/stopped only
with `tools/live.ps1` (start now fails on a rekordbox error dialog instead of
passing it off as the main window, and ends orphaned rekordboxAgent helpers
first); controls and track loads go through the MIDI replay pipe via the
ready-made `tools/live_check.py` (no mouse). Do not write your own scripts for
these tasks.

### L1 Deploy, start, gate
- [x] done
Done by Claude 2026-11-28 (the first Crush run spent 47 min reading and never
started rekordbox): `tools/live.ps1 deploy` -> `OK deploy: built clean and
installed 68cef11`, `start` -> `OK start: rekordbox running`, `gate` ->
`OK gate: all startup lines present, no disabled/failed/unexpected`.

### L2 Publisher live (`tools/live_check.py`)
- [x] done
Done by Claude 2026-11-28. First run: `FAIL header no snapshot` - the C2 writer
reset the seqlock counter on every update (fixed in 7b049a7). After the fix:
`summary: 20 PASS, 0 FAIL` (`work/live/check-20261128-203258.txt`): content IDs
4539488 / 86731317 match master.db, deck1.play 1.00 s/s, pause frozen, BPM
72.508, every fader/trim/EQ/crossfader value MAX 1 / MIN 0 / MID 0.5, tempo
+-6 %. CFX is not published (stays invalid, see C2).

### L3 Node package live, then clean up
- [ ] done
Commands, in order, paste each one's last lines under this task:
1. `py tools/rbwin.py status` - if "not running": `powershell -ExecutionPolicy Bypass -File tools/live.ps1 start`
   then `... tools/live.ps1 gate` (both must print OK; on FAIL write BLOCKED + the line, stop).
2. `py tools/live_check.py --prepare` (loads tracks if needed, starts deck 1).
3. `node node/test.js` - expect deck 1 `play=1`, `pos` growing, non-zero `id` on both
   decks, `fader=1.000`, and a `callbacks:` line.
4. `py tools/live_check.py --stop`, then `powershell -ExecutionPolicy Bypass -File tools/live.ps1 stop`.
5. `rm work/rec/*/final.bin` (copies of rekordbox's memory, no longer needed).
6. Tick this task and R4 in `.hermes/plans/2026-11-27_memory-recording.md`
   (replace its "moved" note with `- [x] done` + "covered by reader plan L1-L3"),
   commit both plan files.

## Phase E: HUMAN (not for Crush; no boxes, the loop only counts "- [ ]")
- mac: `mac/stemmixer.mm` publishing the same block (POSIX shm), separate plan.
- user: merge `merge-reader`, decide on archiving github rekordbox-reader.
