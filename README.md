# StemMixer for rekordbox 7.2.14

Per-stem volume faders (VOCAL / INST / BASS / DRUMS) for each of the four decks
in rekordbox 7.2.14 on Windows.

rekordbox.exe is not modified (it is code-signed). StemMixer is a proxy
`version.dll` placed next to the exe; rekordbox loads it at startup and every
real `version.dll` export is forwarded to `C:\Windows\System32\version.dll`.

## Use

- Copy `.env.example` to `.env` and fill in the paths: rekordbox folder,
  MSVC `vcvars64.bat`, watch folders, import playlist. `.env` is not committed.
- `src\build.bat` builds `build\version.dll` (MSVC 2022, x64).
- `install.ps1` copies the DLL and `StemMixer.ini` into the rekordbox folder;
  `uninstall.ps1` removes them. rekordbox must be closed for both.
- Start rekordbox normally. In the 2-deck layout the mixer gets one extra knob
  column per channel, outside the TRIM/HIGH/MID/LOW knobs:
  VOCAL / INST / DRUMS, plus BASS when 4-stem mode is on
  (Preferences > Extensions > STEMS).
  - Drag a knob up or down to change the level: fully left is silence, 12 o'clock is 0 dB, fully right is +6 dB.
  - Double-click resets a knob to 0 dB, right-click kills/unkills the stem, the mouse wheel fine-tunes.
- The decks give up 40 px each to make room; the mixer itself is unchanged.
- MIDI (controller): hold a modifier button and turn that deck's jog wheel to
  change a stem's level. The defaults are for the DDJ-FLX4: PAD FX1 mode,
  pads 1-4 = VOCAL / INST / DRUMS / BASS. A short tap with no jog movement still
  reaches rekordbox on release, so a stem toggle mapped to the pad in rekordbox's
  MIDI settings keeps working (`ModifierTap=1`; on Windows `ModifierTap=2` acts as 1,
  and the pad LEDs are macOS only). To use other buttons, open the panel
  (Ctrl+Alt+S), press MIDI LEARN under the deck, press the four buttons in the
  order shown, then turn the jog. The `[Midi]` section of `StemMixer.ini`
  describes the options. Turning with the modifier held never scratches or bends,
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

If the exe is not byte-identical to 7.2.14 at the hooked locations, StemMixer
logs this and stays inactive, so a rekordbox update cannot crash because of it.
Do not update rekordbox if you want to keep the knobs; the offsets would have to
be found again for the new version.

## macOS (mac/)

The Windows build above is unchanged; `mac/` is a separate port for rekordbox 7
on macOS (built against 7.2.20, Apple Silicon; 7.2.19 also worked).

- `mac/build.sh` builds `build/mac/libcld.0.dylib` (Xcode command line tools).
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
  in the panel, `[Midi]` in the ini). With `ModifierTap=2` (the default in
  StemMixer.ini) a short tap does not reach rekordbox. Each stem is IN (pad lit)
  or OUT (pad dark), and a tap flips it: IN -> killed, OUT -> 0 dB. Turning a
  stem with pad + jog keeps its state until it reaches silence (OUT) or 0 dB (IN),
  so a tap finishes the fade you started: fading out halfway -> tap kills, fading
  in halfway -> tap brings it to 0 dB. A stem name in the panel and the knob's
  right-click still kill / unkill.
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
- Not ported: STEM waveform scaling (the waveform does not follow the knobs on macOS).

The macOS binary keeps its symbol table, so StemMixer finds everything by name
when it loads (`djengine::DjEngineIF::singletonHolder` → `+0xc8` audio graph →
players at `+0x458`/`+0x464`; `IDjPlayerControl` slots 83/84 = setPartMuteState /
setPartIsoValue; `ISOLATOR_GAIN_TABLE`) instead of using fixed addresses. It hooks only
vtable entries (data), never code. If a name or check does not match after an update, it logs
this and stays inactive.

## How it works (reverse-engineering notes)

All addresses are RVAs in rekordbox.exe 7.2.14 (see `src/offsets.h`).

| What | Where |
|---|---|
| `StretchablePlayerCore::reqSetPartIsoValue(PART, double)` (the STEM ISO gain, thread-safe) | `0x2cf1f30` |
| `IPlayer` (DjPlayerUnit + 0x158) vtable; slot 82 = setPartMute, 83 = setPartIsoValue, 84 = setPartFx | `0x54aacb8` |
| Deck player factory; it appends players in deck order to `graph + 0x420` (juce::Array) | `0x2af0560` |
| `DjPlayerStreamingEventSender` decorator in that array; it wraps the real player at `+0x40` | vtable `0x54a9318` |
| ISO value to gain table: `gain = table[round(v*255)]`, 128 = 1.0, 255 ≈ 2.0 | `0x53e6b60` |
| `audiopart::PART` | INST = 0, VOCAL = 1, DRUMS = 2, BASS = 3 |
| Settings store (rekordbox3.settings as a live juce::PropertySet); `DjLayout` bit 0x2/0x4 = 2/4 decks | `0x5d6fd88` |
| `PlayerPanelL::resized`: gap between the decks in layout 18 (`mov ecx, 0x70`), widened to 192 | `0x17c5ead` |
| `MixerControlPanel::resized` (vtable slot 35): the hook narrows the deck rects at `+0x2a0` so the mixer stays 112 px and centred; the mixer box is at `+0x380` | `0x1732bf0` |
| Import slot of `winmm!midiInOpen`; redirected so the controller's MIDI passes through StemMixer first | `0x32c9d68` |
| STEM waveform: WaveDataZoom worker sums the PCM of the audible stem parts; patched at the "hidden parts list empty" test and at the per-part PCM read so each part is scaled by its knob gain | `0x243f95b`, `0x243fa3d` |
| Zoom waveform cache: recomputed only when the hidden-parts list changes (count at inner +0x6cc, set to -1 to invalidate); tiles re-rendered with `0x244b620` / `0x24419a0` / `0x244b9a0` and swapped into the image's tile map (+0x2a0, lock +0x29c); GPU texture slots (widget +0x9c8, slot +0x50) re-upload when invalidated | |
| `WidgetWaveView` (Component base at +0x648): +0x888 WaveData, +0x7e0 flags (bit 0 = stem waveform), rebuild = `0x18f4fc0` | vtable `0x37f6a48` |
| Import: `0x1dfa440(importer = 0x1255e50(), const juce::StringArray& paths, 0, false, false)`, as called by File > Import > Import Folder (`0x16e7860`); paths built with `juce::String(const wchar_t*)` `0x0e91190` | |
| JUCE 7.0.9 `Component`: name +0x08, bounds +0x38, children +0x58/+0x64, flags +0xd8 (visible = bit 1) | |

The PART order was confirmed at runtime by clicking rekordbox's own stem mute
buttons and logging the calls. The faders were checked with a loopback
recording: killing all three stems of a playing deck drops the output from
about -20 dBFS to -99 dBFS.

The static analysis used Python with pefile and capstone (`tools/rb.py`: RIP-relative
xrefs, RTTI → vtables, `.pdata` function bounds). `tools/mem.py` reads the
live process, and `tools/ui.py` / `tools/rms.py` drove the UI and measured the
audio during testing.
