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
- [x] done
For each control (deck 1/2 fader, trim, HI, MID, LOW, CFX, crossfader): run
memcorr (`work/rec/20261127-224157`), look at the top candidates (`--top 20`):
prefer values in 0..1 or 0..255 that follow the positions exactly, whose owner
object is a deck or mixer class, and whose deck 1 and deck 2 versions sit at the
same offset in the same class. Second clue (evidence rules):
the chain's objects via `rb.vt_owner` + a static read/write of the final offset
quoted as `0x<rva>: <insn>` (rb.xrefs / gdec.ps1). Deck 1 and deck 2 must give
the same offsets in their own objects (if not, write why). Pin in
`src/offsets.h`, one control per commit. No rekordbox needed.

Evidence (run of 2026-11-28; replay recording `work/rec/20261127-232537-replay`
preferred, manual recording `work/rec/20261127-224157` as second process):

Pinned in `src/offsets.h`:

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

memcorr top hits (verbatim; `py tools/memcorr.py <folder> --control <c>
--top 20`, full output kept in `work/r2final.txt`):

```
##### replay
deck1.hi     0x24d90fb8f10 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=juce:/rekordbox/?/MainComponent/?/?/MIXERCONTROLPANEL/?/? +0x270 [.?AVEqControlComp@@]
deck2.hi     0x24d90fb7230 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=juce:/rekordbox/?/MainComponent/?/?/MIXERCONTROLPANEL/?/? +0x270 [.?AVEqControlComp@@]
deck1.mid    0x24d90fb8f18 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=juce:/rekordbox/?/MainComponent/?/?/MIXERCONTROLPANEL/?/? +0x278 [.?AVEqControlComp@@]
deck2.mid    0x24d90fb7238 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=juce:/rekordbox/?/MainComponent/?/?/MIXERCONTROLPANEL/?/? +0x278 [.?AVEqControlComp@@]
deck1.low    0x24d90fb8f20 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=juce:/rekordbox/?/MainComponent/?/?/MIXERCONTROLPANEL/?/? +0x280 [.?AVEqControlComp@@]
deck2.low    0x24d90fb7240 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=juce:/rekordbox/?/MainComponent/?/?/MIXERCONTROLPANEL/?/? +0x280 [.?AVEqControlComp@@]
deck1.trim   0x24df1166f70 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=juce:/rekordbox/?/MainComponent/?/?/MIXERCONTROLPANEL/? +0x260 [.?AVMixerControlComp@@]
deck2.trim   0x24df116f670 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=deck1.iface->+0x4b0->+0xe80->+0x340 +0x260 [.?AVMixerControlComp@@]
crossfader   0x24dc6e08d28 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=juce:/rekordbox/?/MainComponent/?/?/MIXERCONTROLPANEL/? +0x2d8 [.?AVCrossFaderComp@@]
deck1.cfx    0x24da3422db8 f32 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=deck2.sender->+0xed0->+0x460 +0xd8 [.?AVRbxCfxControlBehavior@effectGui@@]
deck2.cfx    0x24da3422dbc f32 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=deck2.sender->+0xed0->+0x460 +0xdc [.?AVRbxCfxControlBehavior@effectGui@@]
deck1.fader  0x24d903a60d8 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 1.0] changes=5
             chain=juce:/rekordbox/?/MainComponent/?/?/MIXERCONTROLPANEL/? +0x238 [.?AVChannelFaderComp@@]
deck2.fader  0x24d903a67f8 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 1.0] changes=5
             chain=juce:/rekordbox/?/MainComponent/?/?/MIXERCONTROLPANEL/? +0x238 [.?AVChannelFaderComp@@]
##### manual
deck1.hi     0x1d7378349e0 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=deck1.iface->+0xec8->+0x800->+0xfc8 +0x270 [.?AVEqControlComp@@]
deck2.hi     0x1d737835c40 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=deck1.iface->+0xec8->+0x800->+0xc08 +0x270 [.?AVEqControlComp@@]
deck1.mid    0x1d7378349e8 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=deck1.iface->+0xec8->+0x800->+0xfc8 +0x278 [.?AVEqControlComp@@]
deck2.mid    0x1d737835c48 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=deck1.iface->+0xec8->+0x800->+0xc08 +0x278 [.?AVEqControlComp@@]
deck1.low    0x1d7378349f0 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=deck1.iface->+0xec8->+0x800->+0xfc8 +0x280 [.?AVEqControlComp@@]
deck2.low    0x1d737835c50 f64 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=deck1.iface->+0xec8->+0x800->+0xc08 +0x280 [.?AVEqControlComp@@]
deck2.trim   0x1d775389c70 f64 holds=[1.0, 0.0, 0.4975, 1.0, 0.0, 0.4945] changes=5
             chain=deck1.iface->+0xec8->+0x800->+0xea8 +0x260 [.?AVMixerControlComp@@]
crossfader   0x1d760cf0468 f64 holds=[1.0, 0.0, 0.4873, 1.0, 0.0, 0.4788] changes=5
             chain=deck1.iface->+0xec8->+0xa60->+0xc8 +0x2d8 [.?AVCrossFaderComp@@]
deck1.cfx    0x1d73b979858 f32 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=deck1.iface->+0x150->+0x720->+0x138 +0xd8 [.?AVRbxCfxControlBehavior@effectGui@@]
deck2.cfx    0x1d73b97985c f32 holds=[1.0, 0.0, 0.5, 1.0, 0.0, 0.5] changes=5
             chain=deck1.iface->+0x150->+0x720->+0x138 +0xdc [.?AVRbxCfxControlBehavior@effectGui@@]
```

Owner objects, found per the R1 caution by walking `roots.json`: the object
whose start is closest below each candidate address, whose recorded `vt` equals
the class vtable; `addr - off` equals the object base in BOTH processes
(instance counts in the replay recording: 4 EqControlComp, 4 MixerControlComp,
6 ChannelFaderComp, 1 CrossFaderComp, 1 RbxCfxControlBehavior):

```
replay: Eq d1 0x24d90fb8ca0 vt 0x3aa6fb0 ; Eq d2 0x24d90fb6fc0 vt 0x3aa6fb0 ;
        ChanF d1 0x24d903a5ea0 vt 0x3aa7638 ; ChanF d2 0x24d903a65c0 vt 0x3aa7638 ;
        MixerC trim d1 0x24df1166d10 vt 0x3aa7240 ; trim d2 0x24df116f410 vt 0x3aa7240 ;
        Xfad 0x24dc6e08a50 vt 0x3aa7ab0 (only instance) ; Cfx 0x24da3422ce0 vt 0x3a231d8 (only instance)
manual: Eq d1 0x1d737834770 vt 0x3aa6fb0 ; Eq d2 0x1d7378359d0 vt 0x3aa6fb0 ;
        trim d2 0x1d775389a10 vt 0x3aa7240 ; Xfad 0x1d760cf0190 vt 0x3aa7ab0 ;
        Cfx 0x1d73b979780 vt 0x3a231d8
```

Second clue, `rb.vt_owner` on each vtable RVA:

```
0x3aa6fb0 (61501360, 0, '.?AVEqControlComp@@')
0x3aa7240 (61502016, 0, '.?AVMixerControlComp@@')
0x3aa7638 (61503032, 0, '.?AVChannelFaderComp@@')
0x3aa7ab0 (61504176, 0, '.?AVCrossFaderComp@@')
0x3a231d8 (60961240, 0, '.?AVRbxCfxControlBehavior@effectGui@@')
```

Static write of each field: the class's own constructor stores the vtable and
initialises it (rb.dis output is VA; the quoted RVAs are VA - 0x140000000, the
same lines quoted in the commits):

```
EqControlComp ctor (0x18eb300):
0x18eb341: mov rsi, rcx                     (rsi = this)
0x18ebc96: movabs rax, 0x3fe0000000000000   (double 0.5)
0x18ebca0: mov qword ptr [rsi + 0x270], rax (HI)
0x18ebca7: mov qword ptr [rsi + 0x278], rax (MID)
0x18ebcae: mov qword ptr [rsi + 0x280], rax (LOW)
MixerControlComp ctor (0x18ece20):
0x18ece56: mov rdi, rcx                     (rdi = this)
0x18ecf86: movabs rax, 0x3fe0000000000000   (double 0.5)
0x18ecf90: mov qword ptr [rdi + 0x260], rax (TRIM; the +0x268 twin never moves)
RbxCfxControlBehavior ctor (0x1733020):
0x1733035: mov rsi, rcx                     (rsi = this)
0x173304c: lea rax, [rip + 0x22f0185] -> 0x3a231d8
0x1733053: mov qword ptr [rsi], rax
0x17332a9: mov dword ptr [rsi + 0xd8], 0x3f000000  (float 0.5, deck 1)
0x17332b3: mov dword ptr [rsi + 0xdc], 0x3f000000  (float 0.5, deck 2)
CrossFaderComp ctor (0x18f0740):
0x18f0768: mov r12, rcx                     (r12 = this, never reassigned)
0x18f07d4: lea rax, [rip + 0x21b72d5] -> 0x3aa7ab0
0x18f07db: mov qword ptr [r12], rax
0x18f08c8: movabs rax, 0x3fe0000000000000   (double 0.5)
0x18f08d2: mov qword ptr [r12 + 0x2d8], rax
ChannelFaderComp ctor (0x18ef490):
0x18ef4b2: mov rdi, rcx                     (rdi = this)
0x18ef4b5: xor r14d, r14d                   (r14 stays 0 to 0x18ef590)
0x18ef52f: lea rcx, [rip + 0x21b8102] -> 0x3aa7638
0x18ef536: mov qword ptr [rdi], rcx
0x18ef590: mov qword ptr [rdi + 0x238], r14
```

`work/r2acc.py` (scans every function reachable from each class vtable and
every function referencing the vtable for `[reg + off]`) found no other writer:
the live value is written by shared JUCE value plumbing, so ctor + vtable store
+ live RTTI is the proof chain.

Deviations from the task text:

- Deck 1 / deck 2 do NOT always sit at the same offset in two per-deck objects:
  the CFX control is ONE `RbxCfxControlBehavior` object serving both decks, so
  the two decks are adjacent floats `+0xd8` / `+0xdc` in the same object (the
  ctor centres both, and both follow their own control in both recordings).
  CrossFaderComp likewise has a single instance (one crossfader).
- The channel fader is pinned from the replay recording only: the manual run's
  MID holds drift (like trim 0.4975 and crossfader 0.4873 above), so its
  `+0x238` candidates fail the constant-within-hold filter there.
- Deck 1 TRIM passes only in the replay recording; the manual run lists only
  deck 2 (`+0x260` holds=[1.0, 0.0, 0.4975, 1.0, 0.0, 0.4945]).
- Rejected candidates: audio-side `SmartFader` pair `+0x58` (deck 1) /
  `+0x60` (deck 2) - heap adjacency, not a class layout (different object
  bases, no shared vtable); `ChannelFaderComp +0x8f0` f32 0..1023 (deck 1
  only); `GainSmoother +0x14/+0x18` f32 reversed gain curve (kept only as an
  un-pinned cross-check for the crossfader); `AutoGainAdjuster`;
  `juce::Slider::Pimpl +0xe0`.
- `work/r2owner.py` (backwards RTTI scan of `final.bin` for the object below
  each candidate) found nothing - objects are freed/reused by session end - so
  the owner walk uses `roots.json`, which already stores each object's vtable
  RVA and RTTI class read live during the recording.

Commit/checker record (one control per commit, in order):
`0f4a627` HI, `7b9914b` MID, `c871a90` LOW, `9f9abc7` TRIM, `8b47d6a` CFX
(both decks), `9d87f71` crossfader, `628de1f` fader. After every commit
`src\build.bat` was clean (no warnings), `py tools/check_offsets.py` printed
`checks failed: 0` (the five new `kRva*Vtbl` anchors PASS with COL offset 0x0)
and `py tools/check_evidence.py HEAD~1..HEAD` passed (4 ok on the last).
`check_evidence.py main..HEAD` still shows the pre-existing
`FAIL 493e21c ... changes offsets.h without checkable evidence`, an old commit
not from this task.

### R3 Cross-check B3/B4 and B5 with the recording (Crush, offline)
- [x] done
Step 16 must show `kPlayerStatePlaying` flipping 4 times and the playhead
growing only while playing; steps 14/15 must move `kBehaviorTempoRatio` with
the slider; the track step (`work/rec/20261127-230053`, three different tracks)
must change the UiPlayer path text at each load and the content ID fields listed
under R1 must equal 24799599 / 143029390 / 242355937. Write the lines.
(Candidates only exist for fields that changed between the first two holds of a
step; a field missing from a `cand_*.npz` is "not recorded", not "did not change".)

  Result (2026-11-28, offline over the frozen dumps; scripts `work/r3*.py`).
  Content ID at track load: PROVEN. Play flag/playhead, tempo ratio copy,
  path text: NOT RECORDED (why below) - written per the "not recorded"
  rule, no weaker candidate picked.

  **Content ID proven at two independent objects.** Deck 1 was loaded 3
  times in `20261127-230053` (snaps.json holds 0/1/2; holds 1/2 re-read
  3x, values stable across reps):

  ```
  $ py work/r3trace.py work/rec/20261127-230053 deck1.track 0x1d7655b38c8:u32@4 0x1d76112ff68:u32@0 0x1d765a4a530:ptr
  0x1d7655b38c8 u32@4 (qword 0x1d7655b38c8 in cand_deck1.track.npz):
    hold 0 "TRACK A"   r0=24799599
    hold 1 "TRACK B"   r0=143029390  r1=143029390  r2=143029390
    hold 2 "TRACK A"   r0=242355937  r1=242355937  r2=242355937
  0x1d76112ff68 u32@0 (qword 0x1d76112ff68 in cand_deck1.track.npz):
    hold 0 "TRACK A"   r0=24799599
    hold 1 "TRACK B"   r0=143029390  r1=143029390  r2=143029390
    hold 2 "TRACK A"   r0=242355937  r1=242355937  r2=242355937
  0x1d765a4a530 ptr: NOT a candidate of deck1.track
  ```

  Exactly the three values the task demanded, in hold order, agreeing on
  both objects. Owners (roots.json 20261127-230053):
  `deck1.uiplayer(state+0x30)->+0x1d8 = 0x1d7655b38a0
  .?AVPlayHistoryManager@UiPlayer@djplay@@` (field +0x2c, the u32 at
  0x1d7655b38cc) and `deck1.iface->+0x1d0->+0x218->+0x268 =
  0x1d76112ff10 .?AVDJPlayerAccess@DJStatusSender@djmonitor@djplay@@`
  (field +0x58 = 0x1d76112ff68). The last hold's ID is Marianela,
  confirmed by the path walk:

  ```
  $ py tools/memdump.py work/rec/20261127-230053 walk "deck1.state(iface+0x120)" 0x30 0x130
    deck1.state(iface+0x120)  0x1d6e291eba0  .?AVDjPlayerState@rbxfrm@@
      [+0x30  ] -> 0x1d765a4a400  .?AVUiPlayer@djplay@@
      [+0x130 ] -> 0x1d76728a180  None
      as text: 'D:/Songs/songs/Warmup/Marianela (Que Pasa) (Intro Clean)-5A-124.mp3'
  ```

  (The snaps.json hold labels are placeholders; the three loads carry
  three distinct IDs.)

  **DB cross-check (2026-11-28).** All three IDs are real library rows.
  the rekordbox library DB is SQLCipher-4 encrypted; a
  read-only copy opened with the key + `PRAGMA cipher_compatibility = 4`
  already in `node/index.js` (table `djmdContent`, query `SELECT ID,
  FileNameL, FolderPath ... WHERE ID IN (...)`):

  ```
  ID=24799599   FolderPath=D:/Songs/songs/Warmup/Tarkan - Şımarık (JONVS Remix).mp3
  ID=143029390  FolderPath=D:/Songs/songs/Warmup/Can We Feel It (Extended Mix).flac
  ID=242355937  FolderPath=D:/Songs/songs/Warmup/Marianela (Que Pasa) (Intro Clean)-5A-124.mp3
  ```

  The 242355937 path matches the memory path text byte for byte, and the
  other two rows are the holds 0/1 loads: ID <-> path now agrees on the
  memory side AND the DB side (this is B5 step 4's expected-ID lookup).

  **Path text not recorded.** `UiPlayer+0x130` (0x1d765a4a530) is not a
  candidate and its whole 4 KB page never entered any candidate set:
  memrec drops dense pages (`tools/memrec.py:30 DENSE = 128`, applied at
  `:105`), in place since 11c3f26 - before all three recordings, so no
  recording can contain that page.

  ```
  $ py work/r3range.py work/rec/20261127-230053 0x1d765a4a000-0x1d765a4b000
  (no output: 0 candidates in every cand_*.npz)
  ```

  **Play flag/playhead and tempo ratio copy: not recorded.** Root cause:
  deck 1 was empty during those steps - in 224157 the first track load
  is 22:56:53, after the play step at 22:56:00 (session.log) - and the
  ratio copy chain (`mov ecx,[rax+0xec]` -> `mov [rdi+0x1a8],ecx`, B4)
  runs per tick only while playing. Evidence:

  - `state+0x10` (0x1d6e291ebb0 manual, 0x24d9025d8f0 replay): NOT a
    candidate of deck1.play in either folder. Whole state pages:
    `r3range 224157 0x1d6e291e000-0x1d6e291f000` -> only 2 hits, both
    `cand_deck1.track.npz` (0x1d6e291ebc8, 0x1d6e291ebd8);
    `r3range 232537-replay 0x24d9025d000-0x24d9025e000` -> 0 hits.
  - `beh+0x1a8` (0x24d906b61d8 deck1, 0x24d906b5c38 deck2) and
    `beh+0x130/0x138` (0x24d906b6160 / 0x24d906b6168): NOT candidates of
    deck1.tempo / deck2.tempo (replay folder; roots
    `deck1.behavior(iface+0x168) = 0x24d906b6030`,
    `deck2.behavior(iface+0x168) = 0x24d906b5a90`, both
    `DjSyncMasterBehavior@rbxfrm`). Behavior pages: manual
    `0x1d72a1d5000-0x1d72a1d6000` -> 0 hits; replay
    `0x24d906b6000-0x24d906b7000` -> only `cand_deck1.master.npz`
    0x24d906b6040/0x24d906b6048 (the master's own fields, not these).
  - Playhead shape scan (224157, deck1.play, 6231 candidates, holds
    PAUSED/PLAYING/PAUSED/PLAYING/PAUSED): `int64 playhead-shaped: 0`,
    `f64 playhead-shaped: 0`; the 14 strictly-increasing candidates
    advance during PAUSED holds too (wall clocks). One play-correlated
    bit exists but is NOT a pinned field: `0x1d6c0d12108 qword` flips
    `0x8000810066ddc9e9 <-> 0x8800810066ddc9e9` exactly 4x (bit 51),
    object reached at `state->+0x120->+0x58 +0xb08`, not DjPlayerState.
  - The tempo slider did move UI-side fields (22 passes, deck1.tempo,
    `work/r3-t1.txt`): `SmartFader@djplay +0x5c/+0x58`,
    `DeckTempoSlider +0x24c/+0x254`, `SimpleValueSource +0x1cc`,
    `DeviceComponent@djplay +0x9c`, uiplayer i32 at +0x1ac - none of
    them the behavior copy.

  Consequence: C3 of the reader plan can read the content ID directly
  (written there); pinning the two ID fields still needs the static
  clue (B5 step 4). A positive check of the play flag/playhead and the
  tempo copy needs a new mini-recording with deck 1 actually playing
  (`py tools/memrec.py session --only deck1.track`) or the LIVE batch.

### R4 Confirm after a restart (LIVE) - moved
Moved to the LIVE batch of `.hermes/plans/2026-11-27_reader-on-stemmixer.md`
(task L1), which runs all live checks in one unattended session. L1 ticks it
there; no box here so offline runs of this plan can finish.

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
