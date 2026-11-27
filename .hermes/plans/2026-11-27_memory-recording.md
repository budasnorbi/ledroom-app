# Memory recording: find the mixer values from one guided session

Replaces the live field hunt of B6 (and re-checks B3/B4) in
`.hermes/plans/2026-11-27_reader-on-stemmixer.md`. The user does a fixed list of
control moves on the DDJ-FLX4 once (~20 min); a recorder reads rekordbox's memory
at every step; afterwards Crush/Qwen finds each value offline from the recording.

Idea: we know for every step which control moved, to which end, and how many
times. A field that belongs to that control must
- have the right type (float32, float64, int32, uint8; tried in that order),
- stay inside the control's range (fader/knob float: `0.0 <= v <= 1.0`, no NaN),
- change exactly when the control moved (N moves = N changes) and stay constant
  while it is held and while every OTHER control moves,
- order the same way as the positions (`min < mid < max`, or reversed).
Very few memory locations pass all of that, so the recording itself proves the field.

## Part 1: how the snapshots are taken (tools/memrec.py)

READ ONLY: `OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_INFORMATION)`,
`VirtualQueryEx`, `ReadProcessMemory`. No debugger, no thread suspension, no
writes (AGENTS.md evidence rule 8). rekordbox keeps running normally.

rekordbox has ~3.6 GB of private read/write memory (2545 regions in the B5 scan),
too much to save at every step, so the recorder works in two kinds of snapshot:

1. **Full snapshot** (~15-30 s): walk every committed `MEM_PRIVATE` region with
   `PAGE_READWRITE` (skip guard/no-access pages, skip regions > 256 MB = audio/GPU
   buffers), read it in 1 MB chunks. Used only twice per control:
   - at `MAX`: write the raw bytes to `work/rec/<stamp>/full.bin` (+ region map
     `full.json`: base, size per region);
   - at `MIN`: read again and compare chunk by chunk with `full.bin` (numpy):
     every 4-byte-aligned offset whose bytes differ becomes a candidate, minus the
     noise set (below). `full.bin` is overwritten by the next control's MAX.
2. **Quick snapshot** (< 1 s): re-read only the candidate addresses (grouped into
   pages). Taken 3 times during every hold (start, middle, end of the 3 s hold),
   so a value that moves while the control is still is dropped.

**Noise set** (session start, nothing touched, decks stopped): two full
snapshots 10 s apart; every offset that differs is noise (meters, timers,
caches) and is excluded from all controls. Quick snapshots of all candidates
of all earlier controls keep running during later controls, so a field that
moves with the wrong control is dropped too.

**Root map** (session end, ~10 s): from the known objects, walk pointers 3 levels
deep (each object read as 0x1000 bytes) and save which address ranges belong to
which path, so a heap address becomes a chain such as
`iface -> +0x120 -> +0x30 + 0x2a4`. Roots:
- per deck: sender, IPlayer, core, source, DjPlayerState (+0x120), UiPlayer
  (+0x120 -> +0x30), DjSyncMasterBehavior (+0x168): the walk of `tools/gains.py`
  plus the offsets already in `src/offsets.h`;
- the mixer JUCE components (`MixerControlComp<N>`, `PartIsoControlComp<N>`,
  `MixerControlPanel`, the crossfader component and their children), found the
  way `tools/jtree.py` walks the tree.
A candidate outside every root range gets a reverse pointer search in the last
`full.bin` (8-byte values pointing into `[cand - 0x1000, cand]`), 2 levels.

Output in `work/rec/<stamp>/` (gitignored, never committed or uploaded: it holds
library data and possibly account tokens): `script.json` (the steps), `snaps.json`
(control, hold, label, rep, time per quick read), `cand_<control>.npz` (qword
addresses + every quick read as raw bytes), `noise.npy`, `roots.json`,
`session.log`, and `final.bin`/`final.json` (one full snapshot at the end, for
`memcorr.py --ptrscan`). `full.bin` is deleted at the end; delete `final.bin`
yourself once R2 is done (task R4).

Disk: ~4 GB peak on D: (138 GB free); RAM ~1 GB for the compare (31 GB installed).

## Part 2: the session (the user, at the DDJ-FLX4)

Before: rekordbox 7.2.20 running with StemMixer (`tools/live.ps1 start`), 2-deck
horizontal layout, Track A (`marianela`) on deck 1, Track B (`control extended`)
on deck 2 (test tracks: see the reader plan), both **stopped** at the start,
master volume low. Then:

```
py tools/memrec.py session
```

The recorder prints every step with a 3-2-1 countdown and a beep; you move the
control on the beep and hold it until the next beep (3 s). Move only the
control named. "Full" steps take longer: keep holding until it says DONE.

| # | Control | Positions in order (hold 3 s each) | Changes |
|---|---|---|---|
| 0 | nothing, hands off | idle, idle (noise set, 2 full snapshots) | 0 |
| 1 | Deck 1 channel fader | MAX(full) MIN(full) MID MAX MIN MAX | 5 |
| 2 | Deck 2 channel fader | MAX(full) MIN(full) MID MAX MIN MAX | 5 |
| 3 | Crossfader | right(full) left(full) centre right left centre | 5 |
| 4 | Deck 1 TRIM | right(full) left(full) centre right left centre | 5 |
| 5 | Deck 1 HI | right(full) left(full) centre right left centre | 5 |
| 6 | Deck 1 MID | same as HI | 5 |
| 7 | Deck 1 LOW | same as HI | 5 |
| 8 | Deck 1 CFX | same as HI | 5 |
| 9-13 | Deck 2 TRIM, HI, MID, LOW, CFX | same as deck 1 | 5 each |
| 14 | Deck 1 tempo slider | top(full) bottom(full) centre top bottom centre | 5 |
| 15 | Deck 2 tempo slider | same | 5 |
| 16 | Deck 1 PLAY/PAUSE | press, wait 3 s, press, wait, press, wait, press (full snapshots at the first two) | 4 |
| 17 | Load Track B on deck 1 from the browser, wait 5 s, load Track A back | (full at each) | 2 |
| 18 | nothing | root map | - |

- Positions: MAX/MIN = fader all the way up/down; knobs full right/left;
  centre = the knob's centre click. Every control ends where it is normally
  (faders up, knobs centred, tempo centred) so the next steps start clean.
- Faders up + track stopped: no sound. Step 16 plays deck 1 (keep master low).
- A mistake (wrong control, missed beep): press `r` to redo the current
  control, `q` to stop; the recording so far is kept.
- About 20 min. After step 18 it prints a summary (candidates per control).

## Part 3: analysis (tools/memcorr.py, then Crush/Qwen)

`py tools/memcorr.py work/rec/<stamp>` prints per control the ranked
candidates that pass all filters:

```
deck1.fader  float32  UiPlayer(+0x120 +0x30) +0x2a4  holds: 1.00 0.00 0.50 1.00 0.00 1.00  changes 5/5  still-in-hold 18/18  quiet-elsewhere yes
```

Filters, in this order, each logged with how many candidates remain:
1. type decode (f32, f64, i32, u8) and range (floats finite, faders/knobs
   `0..1` first; if nothing remains, any finite value - rekordbox may store dB);
2. constant within each hold (3 reads equal, float tolerance 1e-6);
3. change count equals the table (moves of this control) and zero changes
   during every other control's steps and the noise steps;
4. ordering matches the positions (`MIN < MID < MAX` or reversed, consistently);
5. reachable from a root (chain known) - unreachable ones are listed separately.

## Tasks

### R0 Build the recorder and analyser (Claude, not Crush)
- [x] done
Evidence (2026-11-27):
- `py tools/memrec.py selftest` -> `SELFTEST PASS` (fake f32 fader and f64 knob in a
  child Python process found at their exact addresses, random decoy rejected).
- Forbidden-API grep over memrec.py/memcorr.py: no matches (read-only).
- Dry run against rekordbox 7.2.20 (`work/rec/dry1`, nothing touched): full
  snapshot 1944 MB / ~1580 regions in 3-7 s, compare 3-7 s, 3-9 k candidates per
  control; root map 20.6 k deck objects + 30 k JUCE objects in ~75 s.
  memcorr on it: **0 passes for all 16 fader/knob/tempo/play controls** (no false
  positives when nothing moves). The track-load step (categorical, last, no later
  steps to check quietness against) lets noise through: use it only as a
  cross-check, never as proof.
- Expected session length: ~17 min (107 holds at ~7 s, 36 full snapshots, roots,
  final dump).
`tools/memrec.py` (Part 1, Part 2 script built in, `--dry-run` that does every
step without prompting, used to time it) and `tools/memcorr.py` (Part 3).
Check: read-only API use only (`grep` for WriteProcessMemory/DebugActive/
SetThreadContext/SuspendThread prints nothing); dry run against the running
rekordbox finishes; a fake test (`--selftest`: a child Python process owning a
float that the test changes N times) is found by memcorr with the right count.

### R1 The session (user)
- [x] done
Recorded 2026-11-27 with rekordbox 7.2.20 running (same process for both folders):
- `work/rec/20261127-224157`: all 17 controls (1039 s). Use it for everything
  except `deck1.track`. First memcorr pass (`memcorr.txt` in that folder):
  deck1.fader 4 pass, deck2.fader 2, crossfader 76, deck1.trim 3, deck1.hi 29,
  mid 31, low 25, cfx 21, deck2.trim 16, deck2.hi 29, mid 31, low 25, cfx 22.
- `work/rec/20261127-230053`: `deck1.track` redone (`--only deck1.track`), because
  the first run's load step was wrong. The user loaded THREE different tracks, not
  A-B-A: the holds are track IDs 24799599 -> 143029390 -> 242355937 (Marianela last).
  So memcorr's same-label rule rejects the real fields for this step; search the
  raw `cand_deck1.track.npz` by value instead. That search (u32 lanes) already
  shows the content ID following the loaded track at, among others:
  `deck1.uiplayer(state+0x30)->+0x1d8 +0x2c` (class `UiPlayer::PlayHistoryManager`)
  and `deck1.iface->+0x1d0->+0x218->+0x268 +0x58` (class
  `djmonitor::DJStatusSender::DJPlayerAccess`, Pro DJ Link status: likely the
  cleanest source). If one of these is proven, C3 of the reader plan can read the
  content ID directly instead of the DB lookup by path (write that there).
- `work/rec/20261127-232537-replay`: **unattended MIDI replay** of every FLX4
  control (`memrec.py session --replay`, 42 controls, 396 messages, 0 dropped,
  rekordbox restarted before it, so heap addresses differ from the two folders
  above). Positions are exact MIDI values (MIN 0x0000, MID 0x2000, MAX 0x3FFF;
  `--replay --list` prints every step's messages). Prefer this folder for R2:
  memcorr passes per control: deck1/deck2.fader 26 each, trim 18/18, hi 29/29,
  mid 31/31, low 25/25, tempo 22/22, crossfader 72, cfx 21/23,
  headphones.mix 8, headphones.volume 10, master.level 4, fx1/fx2.level 36/36.
  `deck1.play` 0 pass and `deck1/2.master` 0 pass here (likely no playable track
  on deck 1 during the replay): use the manual folder for play.
  **The channel faders ARE among the candidates** (26 passes each in the replay,
  4 and 2 in the manual folder): do not write them off as "not recorded".
- Independent confirmation (same class + same offset passing in BOTH the manual
  and the replay recording, two rekordbox processes): crossfader at
  `GainSmoother +0x14/+0x18` and `AutoGainAdjuster +0xd34/+0xd38` (f32; replay
  holds MAX=0, MIN=1, MID=0.8928: the crossfader's gain curve, reversed);
  deck1.trim at `AutoGainAdjuster +0xcc0` region; deck1.cfx at
  `juce::Slider::Pimpl +0xe0` (f64 1 / 0 / 0.5 - the on-screen knob's value);
  deck1/2.tempo at `DeckTempoSlider +0x24c` (f32, -1 / +1 / 0) and `+0x254`
  (reversed). These are hints from the root map, owner still to be checked.
  Update after memcorr now names the NEAREST object below the address (commit
  "memcorr: owner = nearest object below"), same class + offset in both runs:
  - EQ, both decks: `EqControlComp +0x270` HI, `+0x278` MID, `+0x280` LOW
    (f64 1 / 0 / 0.5, the on-screen knob values; f32 views at +4 are the high
    halves of these doubles, ignore them).
  - trim: `MixerControlComp +0x260` (f64; deck 2 in both, deck 1 in the replay).
  - crossfader: `CrossFaderComp +0x2d8` (f64 1 / 0 / 0.5) and the audio side
    `GainSmoother +0x14/+0x18` (f32 gain curve).
  - CFX: `RbxCfxControlBehavior@effectGui +0xd8` (deck 1) / `+0xdc` (deck 2), f32.
  - tempo: `DeckTempoSlider +0x24c` (f32 -1 / +1 / 0) and `+0x254` (reversed).
  - channel fader (replay only, the manual run's MID holds differ): UI
    `ChannelFaderComp +0x238` (f64 1 / 0 / 0.5), `SmartFader +0x58` (f64), and the
    audio side `ChannelFader +0x8f0` (f32 0..1023).
  The UI component values (…Comp) are the easiest to read but need the JUCE tree
  path per deck (`tools/jtree.py`: the components under `MIXERCONTROLPANEL`);
  the audio-side objects need their chain from the deck graph. Pick per control
  and give the reason. Still check each owner with `rb.vt_owner` and a static
  access (`[reg + 0x270]` etc. in the class's methods) before pinning.

Caution for reading memcorr's "chain" column: it names the root object whose
0x1000-byte window contains the address, i.e. a HINT. The object that really
owns the field may be a different one inside that window (e.g. the EQ values
listed "+0x510 into a juce DrawableButton 'btnDelete'" are surely not the
button's). Before pinning, find the real owner: walk the hinted chain with the
recording's `roots.json`, take the object whose start is closest below the
address and check its class (`cls`, or `rb.vt_owner` on its vtable RVA).

### R2 Mixer values from the recording (Crush, offline)
- [ ] done
For each control (deck 1/2 fader, trim, HI, MID, LOW, CFX, crossfader): run
memcorr (`work/rec/20261127-224157`), look at the top candidates (`--top 20`):
prefer values in 0..1 or 0..255 that follow the positions exactly, whose owner
object is a deck or mixer class, and whose deck 1 and deck 2 versions sit at the
same offset in the same class. Second clue (evidence rules):
the chain's objects via `rb.vt_owner` + a static read/write of the final offset
quoted as `0x<rva>: <insn>` (rb.xrefs / gdec.ps1). Deck 1 and deck 2 must give
the same offsets in their own objects (if not, write why). Pin in
`src/offsets.h`, one control per commit. No rekordbox needed.

### R3 Cross-check B3/B4 and B5 with the recording (Crush, offline)
- [ ] done
Step 16 must show `kPlayerStatePlaying` flipping 4 times and the playhead
growing only while playing; steps 14/15 must move `kBehaviorTempoRatio` with
the slider; the track step (`work/rec/20261127-230053`, three different tracks)
must change the UiPlayer path text at each load and the content ID fields listed
under R1 must equal 24799599 / 143029390 / 242355937. Write the lines.
(Candidates only exist for fields that changed between the first two holds of a
step; a field missing from a `cand_*.npz` is "not recorded", not "did not change".)

### R4 Confirm after a restart (LIVE, short)
- [ ] done
`tools/live.ps1 cycle`, walk every pinned chain in the new process with
`mem.py`: fader/knob values must equal their current physical positions (faders
up = 1.0 or the max seen in R1, knobs centred = the centre value). A chain that
does not resolve after the restart is wrong: back to R2 for that control.
When every control passes: delete `work/rec/<stamp>/final.bin` (it is a copy of
rekordbox's memory).

## Commands (reference)

```
py tools/memrec.py selftest                         # no rekordbox needed; must print SELFTEST PASS
py tools/memrec.py session --dry-run --out work/rec/dry   # timing only, no prompts, results meaningless
py tools/memrec.py session                          # R1, with the user at the controller
py tools/memcorr.py work/rec/<stamp>                # all controls, top 8 each, filter counts per type
py tools/memcorr.py work/rec/<stamp> --control deck1.fader --top 20
py tools/memcorr.py work/rec/<stamp> --ptrscan      # who points at candidates without a chain
py tools/memcorr.py work/rec/<stamp> --loose        # if nothing inside 0..1 passes (dB values)
```
Read the per-type filter counts first: if "quiet-elsewhere" is 0 for every type,
the field was probably not among the candidates (dense page or outside private
RW memory) - write that under the task instead of picking a weaker candidate.
