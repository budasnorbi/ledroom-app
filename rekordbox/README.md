# StemMixer for rekordbox 7.2.19 / 7.2.20

Per-stem volume faders (VOCAL / INST / BASS / DRUMS) for each of the four decks
in rekordbox 7.2.19 and 7.2.20 on Windows (one DLL for both). LEDroom itself supports
7.2.20 only; the 7.2.19 table stays as the reference for porting.

rekordbox.exe is not modified (it is code-signed). StemMixer is a proxy
`version.dll` placed next to the exe; rekordbox loads it at startup and every
real `version.dll` export is forwarded to `C:\Windows\System32\version.dll`.

## Use

- Copy the ledroom-app root `.env.sample` to `.env` (one level up) and fill in the
  StemMixer section: rekordbox folder,
  MSVC `vcvars64.bat`, watch folders, import playlist. `.env` is not committed.
- `src\build.bat` builds `build\version.dll` (MSVC 2022, x64).
- `install.ps1` copies the DLL and `StemMixer.ini` into the rekordbox folder;
  `uninstall.ps1` removes them. rekordbox must be closed for both.
- Start rekordbox normally. In the 2-deck layout the mixer gets one extra knob
  column per channel, outside the TRIM/HIGH/MID/LOW knobs:
  VOCAL / INST / DRUMS, plus BASS when 4-stem mode is on
  (Preferences > Extensions > STEMS).
  - Drag a knob up or down to change the level: fully left is silence, 12 o'clock is 0 dB, fully right is +6 dB.
  - Double-click resets a knob to 0 dB, right-click kills the stem or brings a killed one back to 0 dB, the mouse wheel fine-tunes.
- The decks give up 40 px each to make room; the mixer itself is unchanged.
- MIDI (controller): hold a modifier button and turn that deck's jog wheel to
  change a stem's level. The defaults are for the DDJ-FLX4: PAD FX1 mode,
  pads 1-4 = VOCAL / INST / DRUMS / BASS. Each stem is IN (pad lit) or OUT (pad
  dark), and a short tap with no jog movement flips it: IN -> killed, OUT -> 0 dB.
  Turning a stem with pad + jog keeps its state until it reaches silence (OUT) or
  0 dB (IN), so a tap finishes the fade you started: fading out halfway -> tap
  kills, fading in halfway -> tap brings it to 0 dB. `ModifierTap=1` gives the tap
  to rekordbox instead (e.g. its own pad FX); `PadLeds=0` turns the lights off (the
  DDJ-FLX4 pads are on/off only, no brightness steps).
  To use other buttons, open the panel
  (Ctrl+Alt+S), press MIDI LEARN under the deck, press the four buttons in the
  order shown, then turn the jog. Each controller has its own
  `[Controller.<part of its MIDI name>]` section in `StemMixer.ini` (DDJ-FLX4 and
  XDJ-RX2 ship with it), picked when rekordbox opens that controller; `[Midi]`
  holds the shared options. Turning with the modifier held never scratches or bends,
  because those jog messages do not reach rekordbox.
- Other layouts (4 decks, vertical) have no room for the knobs. There the floating
  panel (Ctrl+Alt+S) still works and shows as many decks as the layout has.
- Loading a new track resets the deck's stem knobs to 0 dB.
- With Preferences > Extensions > STEMS > "STEM Waveform Display" set to Enable,
  the scrolling waveform follows the knobs: each stem's share of the waveform is
  scaled by its level, so a turned-down vocal shrinks out of the waveform. The
  waveform is redrawn piece by piece in place while you turn, without blanking.
  Stretches whose stems are not separated yet (ahead of the play position) show
  the normal waveform and switch over as playback separates them. The overview
  waveform is not changed.
- Update popup: with `[Update] BlockAutoCheck=1` (default) rekordbox no longer
  starts its update manager (`Upmgr rekordbox.exe -ua`) at launch, so the
  "new version available" window does not appear. `0` restores it.
- 1 ms echo: BEAT < on ECHO's shortest step (1/16) goes one step further, to
  1 ms (shown as `1ms`), for Garrix-style build echoes; BEAT > goes back to 1/16.
  Patched in both FX panel modes (single and multi), on the button click and on
  the panel's own beatDown that other inputs call. Log `1 ms echo: on (4 of 4
  calls)`. Same on macOS.
- Watch folders: list folders as `WatchFolder1=...` (up to 9) in the `[Import]`
  section of `StemMixer.ini`. New audio files that appear there, subfolders
  included, are added to the collection the way File > Import > Import Folder
  adds them, so rekordbox skips tracks it already has and runs its usual
  analysis. With `Playlist=custom` the new tracks are also added to that
  playlist (a normal one, not an intelligent playlist or a folder; if it does not
  exist they only go to the collection). A file is taken once its copy has finished. The first start imports
  everything already in the folders; while Library Protection is on, new files
  wait.
- Log: `%LOCALAPPDATA%\StemMixer.log`.

StemMixer recognises the rekordbox build from the exe's header and uses that
build's offsets (log: `rekordbox build 7.2.20 (stamp ..., size ...) -> table
7.2.20`). On any other build it logs `unknown rekordbox build` and stays
inactive, and every hooked location is byte-checked before it is patched, so a
rekordbox update cannot crash because of it. Do not update rekordbox if you
want to keep the knobs; a new build needs its own offset table first.
`[Debug] ForceTable=7.2.20` in StemMixer.ini uses a table on another build
(testing only).

## macOS (mac/)

The Windows build above is unchanged; `mac/` is a separate port for rekordbox 7
on macOS (built against 7.2.20, Apple Silicon; 7.2.19 also worked).

- `mac/build.sh` builds `build/mac/libcld.0.dylib` (Xcode command line tools).
- Once: `mac/make-signing-cert.sh` creates a local code-signing certificate
  ("StemMixer Local Signing", self-signed, login keychain; macOS asks once to
  let codesign use it: Always Allow). `install.sh` signs the copy with it, so
  macOS keeps the copy's microphone / camera permission across reinstalls; its
  signing requirement accepts Pioneer's signature or this certificate, so the
  same permission also fits the original app. Without it the copy is signed ad
  hoc and macOS asks again after every install.
- Close rekordbox, then run `mac/install.sh` (no sudo). It makes
  `~/Applications/rekordbox StemMixer.app`: a copy of rekordbox whose
  `libcld.0.dylib` is StemMixer (it re-exports the original, shipped as
  `libcld.0.orig.dylib`), re-signed locally with rekordbox's own entitlements.
  The original `rekordbox.app` is never changed: macOS checks a signed app's
  seal on every launch and reports a modified one as damaged. Start the copy
  to use StemMixer and the original to go without; they share the library and
  settings, but only one can run at a time. Run install again after a rekordbox update.
  `mac/uninstall.sh` deletes the copy.
- Settings: `~/Library/Application Support/StemMixer/StemMixer.ini` (`[Parts]`, `[Window] ShowPanel`).
  Log: `~/Library/Logs/StemMixer.log`.
- Ctrl+Option+S toggles the floating panel: per deck VOCAL / INST / DRUMS / BASS
  faders (same scale as on Windows), a stem name kills/unkills it, RESET goes back to 0 dB.
  Loading a track resets the deck to 0 dB. The faders only take effect once
  rekordbox has the track's stems (download/separate them first).
- MIDI works as on Windows (hold a pad + turn the jog = stem level, MIDI LEARN
  in the panel, `[Midi]` + `[Controller.*]` in the ini), including the IN / OUT pad tap rule. A stem
  name in the panel and the knob's right-click kill a stem or bring it back to 0 dB.
- Pad LEDs (DDJ-FLX4; on/off only): a learned modifier pad is lit while its stem
  is IN and dark while OUT (BASS stays dark in 3-stem mode).
  StemMixer redirects rekordbox's `MIDISend` / `MIDISendEventList` imports,
  drops rekordbox's own light messages for those pads and sends its own through
  rekordbox's port to the controller, again once a second because a pad-mode
  switch resets the lights. `[Midi] PadLeds=0` turns this off; `LogOut=1` logs
  the note messages rekordbox sends to the controller (to find a controller's
  LED notes).
- Watch folders work as on Windows (`[Import]` in the ini; `mac/install.sh`
  fills `WatchFolderN` / `Playlist` from `WATCH_FOLDER_N` / `IMPORT_PLAYLIST`
  in `.env`; `~/` is allowed). The playlist is looked up in `master.db`
  through rekordbox's own SQLCipher library, read-only. A file counts as
  complete once its size and time stamp stayed the same for one interval.
- Ctrl+Option+D writes rekordbox's component tree (class, name, bounds) to the
  log: a diagnostic for mapping the macOS layout.
- In-mixer stem knobs (2-deck layout) as on Windows: StemMixer widens the gap
  between the decks from 112 to 192 px (two instructions in
  `PlayerPanelL::resized`, patched at load time), keeps the mixer itself at
  112 px through a hook on `MixerControlPanel::resized` (deck areas at `+0x2e0`,
  mixer box at `+0x3c0`), and draws the knobs in views added to rekordbox's
  window. Patching code needs the
  `com.apple.security.cs.disable-executable-page-protection` entitlement, which
  `mac/install.sh` adds to the copy; without it StemMixer skips the knobs.
- Update popup: with `[Update] BlockAutoCheck=1` (default) the copy does not
  start its update manager (`Upmgr rekordbox.app ... -ua`) at launch; the menu's
  own update check and the original `rekordbox.app` are unaffected. StemMixer
  finds that one call in `MainAppWindow::onUiInitialized()` (the `bl launchUpmgr`
  whose argument is `"-ua"`) and replaces it with a NOP; log `update check:
  automatic Upmgr launch blocked`.
- Deck state for other programs, as on Windows: the same block
  (`src/deckstate.h`) in POSIX shared memory `/StemMixerDeckState`, updated every
  5 ms: play position, BPM, tempo, playing, content ID, channel fader, trim, EQ
  hi/mid/low, crossfader, deck count, StemMixer's stem levels (CFX is not
  published). The segment outlives rekordbox, so readers only trust it while
  StemMixer holds its `fcntl` lock on `deckstate.lock` in the support folder
  (`tools/deckstate.py` and the Node package check this).
- MIDI replay for tests: with `[Midi] Replay=1` StemMixer listens on the Unix
  socket `~/Library/Application Support/StemMixer/midi.sock` (mode 0600), same
  line protocol as the Windows pipe (`C ` prefix = through the stem pad / jog
  logic first). Off by default.
- Not ported: STEM waveform scaling (the waveform does not follow the knobs on macOS).

The macOS binary keeps its symbol table, so StemMixer finds everything by name
when it loads (`djengine::DjEngineIF::singletonHolder` → `+0xc8` audio graph →
players at `+0x458`/`+0x464`; `IDjPlayerControl` slots 83/84 = setPartMuteState /
setPartIsoValue; `ISOLATOR_GAIN_TABLE`) instead of using fixed addresses. It hooks
vtable entries and import slots (data); the only code it rewrites are the two
mixer-gap instructions and the startup `bl launchUpmgr`, each found by pattern and
checked before writing. Field offsets it reads are quoted with their arm64
disassembly in `mac/stemmixer.mm`. If a name or check does not match after an
update, it logs this and that feature stays off.

Live tests on macOS (`tools/live.sh`, Python tools with `work/venv/bin/python`,
see AGENTS.md): `sh tools/live.sh cycle` (build, install, start, log gate), then
`tools/live_check.py` (deck state against replayed controls) and
`tools/stem_check.py` (stem pads and jog through the replay socket).

## Node package (node/)

[node/](node/) is the rekordbox-reader Node package: it reports deck values
(play position, BPM, faders, knobs, song ID) of a running rekordbox through
`trackChanges` (the legacy 16-value array for decks 1–2) and `trackState` (the
full published block: `deckCount`, `crossfader`, four decks with stems, trim,
EQ, CFX knob on Windows) and looks up tracks through `getSongByID`. It requires StemMixer to be
installed first (`install.ps1`, rekordbox closed) in addition to rekordbox
itself, and reads the deck state StemMixer publishes in the
`Local\StemMixerDeckState` shared memory (macOS: `/StemMixerDeckState`, only
while StemMixer holds its writer lock; `getSongByID` reads
`~/Library/Pioneer/rekordbox/master.db` there) (`src/deckstate.h`, see
`../.hermes/plans/2026-11-27_reader-on-stemmixer.md`); the 6.6.x-era
`reader.dll` is gone. The old 6.6.x reader sources were removed on 2026-12-03;
they are in git history (`git log -- rekordbox/legacy`).

Build it and check it against a fake publisher:

```
cd node
npm install
npm run configure
npm run build
py tools/deckstate_mock.py 20    # fake publisher (not needed with rekordbox running; python3 on macOS)
node node/test.js                # from the repo root: prints the deck values for 10 s
```

Use it from another project with [yalc](https://github.com/wclr/yalc), as the
6.6.x readme described:

```
yalc publish              # in node/, publishes rekordbox-reader locally
yalc add rekordbox-reader # in your project
```

In ledroom-app (this folder is its `rekordbox/`) it is the `rekordbox-reader`
workspace package (`pnpm-workspace.yaml`).

The addon uses Node-API 8, so one build loads in Node and in Electron (checked
with Electron 45.4.1) without an Electron-specific rebuild. `getSongByID` loads
its sqlcipher module only on first use.

```js
const { trackChanges, trackState, getSongByID } = require("rekordbox-reader");

trackChanges((changes) => console.log(changes)); // 16 values, or [] while no publisher
const stop = trackState((state) => console.log(state)); // full block, or null while no publisher
stop(); // unsubscribe: no more callbacks, the process may exit
```

TypeScript types ship in [node/index.d.ts](node/index.d.ts):

```ts
import { trackState, getSongByID, DeckStateValid, TrackState } from "rekordbox-reader";

trackState(async (s: TrackState | null) => {
  const d = s?.decks[0];
  if (d && d.valid & DeckStateValid.contentId) console.log((await getSongByID(d.contentId))?.Title);
});
```

A value means something only while its `valid` bit is set. The callbacks fire on
every change (the playhead moves in ~43 ms steps, about 24 callbacks/s per
playing deck). Each subscription polls on its own thread and keeps the process
alive until the function it returns is called.
`getSongByID` opens master.db read-only and resolves `null` for an unknown ID.

## How it works (reverse-engineering notes)

All addresses below are RVAs in rekordbox.exe 7.2.20 (`src/offsets/rb_7_2_20.h`; the 7.2.19 values are in `src/offsets/rb_7_2_19.h`; `py tools/check_offsets.py` verifies every table statically).

| What | Where |
|---|---|
| `StretchablePlayerCore::reqSetPartIsoValue(PART, double)` (the STEM ISO gain, thread-safe) | `0x301b860` |
| `IPlayer` (DjPlayerUnit + 0x158) vtable; slot 82 = setPartMute (`0x2e2c260`), 83 = setPartIsoValue (`0x2e2c240`); both forward to the core at `+0x100` | `0x57e92d8` |
| Deck player factory; it appends players in deck order to `graph + 0x430` (juce::Array) | `0x2cd6020` |
| `DjPlayerStreamingEventSender` decorator in that array (made by `DjPlayerConfig` slot 1); it wraps the real player at `+0x50` | vtable `0x57e6f08` |
| ISO value to gain table: `gain = table[round(v*255)]`, 128 = 1.0, 255 ≈ 2.0 | `0x5753020` |
| `audiopart::PART` | INST = 0, VOCAL = 1, DRUMS = 2, BASS = 3 |
| Settings store (rekordbox3.settings: lazy facade, juce::PropertySet* at `+0x10`); `DjLayout` bit 0x2/0x4 = 2/4 decks | `0x611aa20` |
| `PlayerPanelL::resized`: gap between the decks in layout 18 (`mov ecx, 0x70`, only while the mixer is shown), widened to 192 | `0x18ffdf2` |
| `MixerControlPanel::resized` (vtable slot 39): the hook narrows the deck rects at `+0x2b0` so the mixer stays 112 px and centred; the mixer box is at `+0x390` | `0x186f280` |
| Import slot of `winmm!midiInOpen`; redirected so the controller's MIDI passes through StemMixer first | `0x3514df8` |
| STEM waveform: WaveDataZoom worker (`0x25ae2e0`) sums the PCM of the audible stem parts; patched at the "hidden parts list empty" test and at the per-part PCM read so each part is scaled by its knob gain | `0x25ae8fb`, `0x25ae9dd` |
| Zoom waveform cache: recomputed only when the hidden-parts list changes (count at inner +0x6cc, set to -1 to invalidate); tiles re-rendered with `0x25ba4e0` / `0x25b0940` / `0x25ba860` and swapped into the image's tile map (+0x280, lock +0x27c); GPU texture slots (widget +0x9d8, slot +0x50) re-upload when invalidated | |
| `WidgetWaveView` (Component base at +0x648): +0x898 WaveData, +0x7f0 flags (bit 0 = stem waveform), lock +0x8d0, repaint via the base at +0x758 (slot 5) | vtable `0x3a84ea0` |
| Import: `0x1f34470(importer = 0x1380ab0(), const juce::StringArray& paths, 0, false, false)`, as called by File > Import > Import Folder (command handler `0x1824840`, after the library-protection check `0x1dd5460(0x1dbf8c0())`); paths built with `juce::String(const wchar_t*)` `0x2a6e3e0` | |
| JUCE 8.0.8 `Component`: name +0x08, bounds +0x38, children +0x58/+0x64, flags +0xe8 (visible = bit 1); `resized` = vtable slot 39 | |

The PART order was confirmed at runtime by clicking rekordbox's own stem mute
buttons and logging the calls. The faders were checked with a loopback
recording: killing all three stems of a playing deck drops the output from
about -20 dBFS to -99 dBFS.

The static analysis used Python with pefile and capstone (`tools/rb.py`: RIP-relative
xrefs, RTTI → vtables, `.pdata` function bounds). `tools/mem.py` reads the
live process, and `tools/ui.py` / `tools/rms.py` drove the UI and measured the
audio during testing.
