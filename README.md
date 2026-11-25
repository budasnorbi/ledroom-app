# StemMixer for rekordbox 7.2.19

Per-stem volume faders (VOCAL / INST / BASS / DRUMS) for each of the four decks
in rekordbox 7.2.19 on Windows.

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
  - Double-click resets a knob to 0 dB, right-click kills/unkills the stem (unkill restores the previous level), the mouse wheel fine-tunes.
- The decks give up 40 px each to make room; the mixer itself is unchanged.
- MIDI (controller): hold a modifier button and turn that deck's jog wheel to
  change a stem's level. The defaults are for the DDJ-FLX4: PAD FX1 mode,
  pads 1-4 = VOCAL / INST / DRUMS / BASS. A short tap with no jog movement
  kills/unkills that stem, like a right-click on its knob (`ModifierTap=1` gives
  the tap to rekordbox instead, e.g. for its own pad FX). To use other buttons, open the panel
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

If the exe is not byte-identical to 7.2.19 at the hooked locations, StemMixer
logs this and stays inactive, so a rekordbox update cannot crash because of it.
Do not update rekordbox if you want to keep the knobs; the offsets would have to
be found again for the new version.

## How it works (reverse-engineering notes)

All addresses are RVAs in rekordbox.exe 7.2.19 (see `src/offsets.h`; `py tools/check_offsets.py` verifies them statically).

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
