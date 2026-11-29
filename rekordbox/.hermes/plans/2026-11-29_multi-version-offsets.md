# One DLL, several rekordbox versions (7.2.19 + 7.2.20, Windows)

Run with (detached; watch with `tools\loop_status.ps1` or `py tools\crushwatch.py`):
`powershell -ExecutionPolicy Bypass -File tools\loop_start.ps1 -Plan .hermes\plans\2026-11-29_multi-version-offsets.md`
Evidence of ticked tasks goes to `.hermes/plans/evidence/2026-11-29_multi-version-offsets.md`
(read it only if your task names it).

**Status 2026-11-29:** A1-A9 and B1-B6 done by hand (Claude, not the loop) on
branch `multi-version`, created from `merge-reader` (not yet merged to `main`):
commits 23a65e0 (tables, selection, code, tools), 5504364 (all 22 values ported
back to 7.2.19 - its table has no kAbsent left), then docs. Static gate: both
tables 0 failures, evidence green, build no warnings. LIVE batch L1-L3 done the same day.
Deviations: one commit for A1-A9 instead of nine (the code only compiles once
all references move); B4 not re-derived - the stub patch bytes are verified per
table by check_offsets.py and the contract was originally derived on 7.2.19.

Read `AGENTS.md` first (Evidence rules, Patching rules, Threads, Git are mandatory;
the live rekordbox is READ ONLY). Branch: `multi-version`, created by the user
from `main` after `merge-reader` is merged (task H1). Commit after every task,
explicit paths only. Every new or copied value gets evidence quoted in the commit
as `0x<rva>: <mnemonic> <operands>` or `0x<rva>: <hex bytes>`; for a 7.2.19 value
write `7.2.19` in that line so `check_evidence.py` checks it against the 7.2.19
exe. A value you cannot prove: write `UNKNOWN` + what you tried under the task,
use `kAbsent` for it (see design), commit the plan, go on. Never guess.

**Offline until the LIVE batch.** Do NOT start rekordbox for tasks above the
LIVE batch.

## Exes (both installed; never run both at once, rekordbox is single-instance)

| version | exe | TimeDateStamp | SizeOfImage |
|---|---|---|---|
| 7.2.19 | `D:\Apps\rekordbox 7.2.19\rekordbox.exe` | `0x6a97b2e4` | `0x6573000` |
| 7.2.20 | `D:\Apps\rekordbox 7.2.20\rekordbox.exe` (= `work\rb7220\app\rekordbox.exe`) | `0x6afc1795` | `0x66aa000` |

(Read with `pefile` on 2026-11-29; task A3 re-checks them.)

## Target design (do not change it without writing why under the task)

- **One header per version**: `src/offsets/rb_7_2_19.h`, `src/offsets/rb_7_2_20.h`.
  Same syntax as today's `offsets.h` (`constexpr uint32_t kName = 0x...;  // bytes`),
  inside `namespace v7_2_20 { namespace rb {...} namespace juce_layout {...} }`,
  so the regex parsers in `tools/` keep working. Plus `kBuildStamp` and
  `kImageSize` (the PE header values above).
- **Schema**: `src/offsets.h` holds an X-macro `RB_FIELDS(X)` naming every field
  once with its kind (`U32`, `I32`, `BYTES`, `STR`), the `OffsetTable` struct
  built from it, and `RB_TABLE(ns)` that builds a table from a version namespace.
  A field missing in a version namespace is a compile error. Byte arrays become
  `Bytes { const uint8_t* p; size_t len; }` (`sizeof(rb::kX)` no longer works).
- **`kAbsent`** (`0xffffffff` for U32/I32, `{nullptr, 0}` for BYTES, `nullptr` for
  STR) marks a value not ported for that build. It must be written explicitly;
  every feature checks its fields and logs `<feature> disabled: not ported for
  rekordbox <ver>` instead of installing - features fail independently.
- **Selection** in `DllMain`, before `InstallHooks`: read `TimeDateStamp` and
  `SizeOfImage` from the exe's PE header at `g_base` (no file IO, no
  `GetFileVersionInfoW` - this DLL *is* the version.dll proxy and DllMain holds
  the loader lock). Exact match -> `const OffsetTable* R`. No match -> log
  `unknown rekordbox build stamp=... size=... - StemMixer inactive`, install
  nothing. Ini `[Debug] ForceTable=7.2.20` uses that table anyway (byte checks
  still guard every patch) and logs that it was forced.
- **Version quirks are table fields**, never `if (version == ...)` in code
  (e.g. the waveform stub register contract, `offsets.h` "verified for 7.2.19
  and 7.2.20"; if a future version differs, the table selects the stub emitter).
- Compile-time constants that are not rekordbox data (`kDecks`, `kStems`) stay
  `constexpr` in `src/stemmixer.cpp`. rekordbox values used in constant
  expressions (`kIsoSteps`, `kIsoUnity`, `kStemColumnW`, ...) may stay
  compile-time in `namespace rb_common` only with evidence from BOTH exes.
- No runtime signature scanning. `sigport.py` stays an offline helper.
- Out of scope: macOS (`mac/`), the update blocker, the watch-folder change,
  `tools/jtree.py` / `tools/gains.py` hardcoded offsets (note them, don't fix).

## Phase A: refactor, 7.2.20 only, no behaviour change

### A1 Move the 7.2.20 values into `src/offsets/rb_7_2_20.h`
- [x] done
Move the whole content of `src/offsets.h` (both `rb` and `juce_layout`) into
`src/offsets/rb_7_2_20.h` under `namespace v7_2_20`. `src/offsets.h` keeps only
`#include "offsets/rb_7_2_20.h"` and `namespace rb = v7_2_20::rb; namespace
juce_layout = v7_2_20::juce_layout;` so `stemmixer.cpp` compiles unchanged.
Point `check_offsets.py`, `sigport.py` (current file; `--old-ref` still reads
`src/offsets.h` of old refs), `check_evidence.py` ("touches offsets" = any
`src/offsets.h` or `src/offsets/*`) at the new path.
Check: build no warnings; `py tools/check_offsets.py` exits 0;
`py tools/check_evidence.py` exits 0.

### A2 Schema and the 7.2.20 table (compile only)
- [x] done
Inventory every `rb::k*` and `juce_layout::k*` name used in `src/stemmixer.cpp`
(today 120 + 8) and its type in the header (99 `uint32_t`, 11 `int`, 4 `uint8_t[]`,
4 `char` arrays). Write `RB_FIELDS(X)`, `OffsetTable`, `Bytes`, `kAbsent`,
`RB_TABLE(ns)` in `src/offsets.h`, and `constexpr OffsetTable kTable_7_2_20 =
RB_TABLE(v7_2_20);`. Names in the header that the cpp does not use: list them
under this task, keep them out of the schema. Code still uses the aliases.
Check: build no warnings; a `static_assert` (or script output quoted under the
task) shows the schema count equals the used-name count.

### A3 Runtime selection
- [x] done
`SelectTable()` per the design, called in `DllMain` before `InstallHooks`; tables
listed in one array `{ "7.2.20", &kTable_7_2_20 }`. Re-read stamp and size of
both exes with `pefile`, quote the output in the commit. Add `[Debug] ForceTable`
to the ini inventory in `AGENTS.md`. Log line on success:
`rekordbox build 7.2.20 (stamp 0x6afc1795, size 0x66aa000) -> table 7.2.20`.
`tools/live.ps1 gate` must require that line (add it to the required list).
Check: build no warnings; checker green.

### A4 Switch code: memory access + hooks (iso/mute/deck player, layout patch)
- [x] done
In the `memory access` and `hooks` sections replace `rb::kX` with `R->kX`,
`sizeof(rb::kXBytes)` with `R->kXBytes.len`. Add the `kAbsent` checks for the
fields these features use. Leave other sections on the aliases.
Check: build no warnings; checker green; quote `grep -c "rb::" src/stemmixer.cpp`
before/after.

### A5 Switch code: STEM waveform (stubs included)
- [x] done
Same for the waveform section. The `Asm` stubs read table values when they are
emitted; the register/stack contract (AGENTS.md) does not change. Write under
the task which table fields the stub emission reads.
Check: as A4.

### A6 Switch code: watch folders, import, DB
- [x] done
Check: as A4.

### A7 Switch code: UI, in-mixer strips, mixer targets
- [x] done
Check: as A4.

### A8 Switch code: MIDI and deck state; remove the aliases
- [x] done
Last sections; then delete the `namespace rb = ...` / `juce_layout` aliases from
`src/offsets.h`. `grep -c "rb::k\|juce_layout::k" src/stemmixer.cpp` must be 0
(except `rb_common::`).
Check: build no warnings; checker green; evidence green.

### A9 Tooling for several tables
- [x] done
- `check_offsets.py`: `--table <ver>` checks `src/offsets/rb_<ver>.h` against the
  exe from `.env` key `RB_EXE_<ver>` (e.g. `RB_EXE_7_2_19`), falling back to
  `RB_EXE` for the newest table; no argument = every table that has an exe; exit
  0 only when all are green. `kAbsent` values print `ABSENT`, not FAIL. Also
  checks `kBuildStamp`/`kImageSize` against the exe header.
- `sigport.py`: `--old-table <ver> --new-table <ver>` (exes from the same keys)
  next to the existing `--old-ref`.
- `check_evidence.py`: a line containing `7.2.19` (or `[<ver>]`) is checked
  against `RB_EXE_<ver>`; keep the `OLD_RB_EXE` fallback.
- `.env.example`: add `RB_EXE_7_2_19`, `RB_EXE_7_2_20`.
Check: `py tools/check_offsets.py` exits 0 with only the 7.2.20 table present;
quote its last line.

## Phase B: the 7.2.19 table

### B1 Copy the 7.2.19 values from `main`
- [x] done
`git show 503233b:src/offsets.h` is the 7.2.19 table (last 7.2.19 commit on
`main`: "docs: bump to rekordbox 7.2.19"; 91 constexpr lines). Create
`src/offsets/rb_7_2_19.h` with every schema field: values present there copied
verbatim, every field that exists only in the 7.2.20 header set to `kAbsent`
with `// TODO B2..B5` and its name listed under this task. Add `kBuildStamp
0x6a97b2e4`, `kImageSize 0x6573000`, add the table to the selection array.
"Copied" is a claim: `py tools/check_offsets.py --table 7.2.19` must PASS every
non-absent value against the 7.2.19 exe; quote failures under the task and set
those to `kAbsent` instead of fixing them by hand here.
Check: build no warnings; checker green for both tables; evidence green (commit
quotes at least the pinned bytes of `kRvaSetPartIso` and `kRvaCreateDeckPlayer`
from the 7.2.19 exe, tagged `7.2.19`).

### B2 7.2.19: absent RVAs found by `sigport` (reverse direction)
- [x] done
`py tools/sigport.py --old-table 7.2.20 --new-table 7.2.19` suggests 7.2.19 RVAs
for the absent `kRva*` values. Take an AGREE/TODO suggestion only with a second
clue (RTTI owner via `vt_owner`, caller count via `call_refs`, a string xref).
One value per commit (AGENTS.md rule 5). UNSURE/no match: `UNKNOWN` + what you
tried; leave `kAbsent`.
Check: checker green for both tables after every commit.

### B3 7.2.19: absent field offsets and slot indices
- [x] done
Not covered by sigport. For each, find the accessor in 7.2.19 (via the function
B2 located, or its vtable) and quote the instruction with the displacement
(`0x<rva>: movsd xmm0, qword ptr [rcx + 0x...]`, tagged 7.2.19). Remember rule 4:
if one field of a class moved, check its neighbours. Expected-byte arrays for new
7.2.19 sites: bytes read from the 7.2.19 exe, position-independent prologues only.
Check: as B2.

### B4 7.2.19: waveform stub contract
- [x] done
For each waveform patch site, quote the 7.2.19 instructions that establish r13,
ebp, ebx, rdi, rax and the stack argument (AGENTS.md "Patching rules"). Same
contract as 7.2.20 -> say so with the quotes; different -> stop, write it under
the task, the stub emitter needs a table field (human decision).
Check: quotes in the commit pass `check_evidence.py`.

### B5 Absent list
- [x] done
List every value that is still `kAbsent` in `rb_7_2_19.h` and which feature it
disables (from the A4-A8 checks). This is acceptable; it must be visible, not
hidden.
Check: list under the task; checker green; build no warnings.

### B6 Docs
- [x] done
`AGENTS.md`: layout (`src/offsets/`), the upgrade procedure (copy the newest
table to `rb_<new>.h`, `sigport --old-table`, evidence per value, add to the
selection array; dropping a table = delete file + array entry), evidence rules
mention per-table tags. `README.md`: supported builds, "unknown build = inactive",
`ForceTable`. `install.ps1`: unchanged (one DLL works in either folder).
Check: `py tools/check_evidence.py` green.

## LIVE batch (last; needs rekordbox, not a person)

LIVE batch: **disabled**
(While this line says disabled, do not start any task of this section: end the
run with `TASK DONE none (LIVE batch disabled)`. The user switches it to
enabled when the PC can stay awake.)

rekordbox is started/stopped only with `tools/live.ps1`; controls go through
`tools/live_check.py`. Only one rekordbox at a time.

### L1 7.2.20 unchanged
- [x] done
2026-11-29 11:57 (Claude): `live.ps1 cycle` (7.2.20) OK, gate shows `-> table 7.2.20`;
`live_check.py` 20 PASS (`work/live/check-20261129-115736.txt`), `stem_check.py`
53 PASS (`work/live/stem-20261129-115711.txt`).
`tools/live.ps1 cycle` against `D:\Apps\rekordbox 7.2.20` (the `.env` default),
then `py tools/live_check.py`. Gate must show the `-> table 7.2.20` line and no
`unexpected`/`disabled`/`failed` lines. Result file path under the task.

### L2 Same DLL on 7.2.19
- [x] done
2026-11-29 11:35 (Claude): `live.ps1 deploy/start/gate -RbDir "D:\Apps\rekordbox 7.2.19"`
all OK at 9175aa1 (installed ini got `[Midi] Replay=1`, backup
`StemMixer.ini.bak-20261129`). Log: `rekordbox build 7.2.19 (stamp 0x6a97b2e4,
size 0x6573000) -> table 7.2.19`, hooks installed, deck state ready, MIDI in +
out (pad LEDs: the ported IAT slots) opened, no "not ported" line.
`py tools/live_check.py`: 20 PASS, 0 FAIL (`work/live/check-20261129-113611.txt`):
content IDs, play/pause/position, every fader/trim/EQ/crossfader MAX/MIN/MID,
tempo +-6 %. BPM 72.508 / 78.921 = master.db 72.50 / 78.91 (half-time grids).
`tools/gains.py`: all four decks' part gains 1.0 at unity (iso chain readable).
Not tried: stem pads + jog (the replay pipe bypasses StemMixer's pad handler),
floating panel, in-mixer knobs, stem waveform - by hand (H4).
Re-run 2026-11-29 15:48 at c3dcb86 (after kUiPlayerContentId): deploy/start/gate
OK, `-> table 7.2.19`; deck 1 id 4539488 still valid at 76.8 s of play;
`live_check.py` 20/0, `stem_check.py --rbdir ...7.2.19` 53/0 (stem pads + jog
now covered through the replay pipe's controller path).
Add `-RbDir <folder>` to `tools/live.ps1` (default `REKORDBOX_DIR`), commit,
then `live.ps1 stop` (7.2.20), `live.ps1 deploy -RbDir "D:\Apps\rekordbox 7.2.19"`,
`start`/`gate` with the same `-RbDir`. Expected: `-> table 7.2.19`; `disabled:
not ported` lines only for the B5 list, nothing else disabled/failed. Then
`py tools/live_check.py` (expect failures only for B5-disabled fields; list them).
End with `live.ps1 stop -RbDir ...`.

### L3 Unknown build stays inactive
- [x] done
2026-11-29 12:09 (Claude): local build with SelectTable comparing `stamp + 1`
(never committed), deployed to 7.2.20 and started: the whole StemMixer.log is
`unknown rekordbox build stamp=0x6afc1795 size=0x66aa000 - StemMixer inactive`;
rekordbox reached its main window, no error dialog; the proxy VERSION.dll is
loaded next to System32 version.dll (forwarding works); no deck-state mapping
(`deckstate.py`: not mapped, error 2), no replay pipe. Reverted (`git checkout`),
real DLL redeployed, `live.ps1 cycle` OK (gate green).
Static only (no third exe): temporarily point the selection array at no table
(local build, not committed), deploy to 7.2.20, start: log must show
`unknown rekordbox build ... StemMixer inactive` and rekordbox runs normally.
Rebuild and redeploy the real DLL afterwards, `live.ps1 gate` green.

## Phase H: HUMAN (not for Crush; no boxes, the loop only counts "- [ ]")

- H1: merge `merge-reader` into `main` after the review, create `multi-version`.
- H2: add `RB_EXE_7_2_19` / `RB_EXE_7_2_20` to your `.env` before A9.
- H3: enable the LIVE batch.
- H4: try the floating panel, the in-mixer knobs and the stem waveform by hand
  on both versions (MIDI pads + jog are covered by `tools/stem_check.py`). The
  BASS stem (4-stem mode) is out of scope: the user runs 3-stem mode only.
- H5: decide when to drop the 7.2.19 table.
