> **Done / superseded (2026-11-27).** The Mac build has pad LEDs and a new tap rule
> (IN / OUT, see README), and the Mac behaviour is now the reference: Windows was
> changed to match it in branch `7.2.20`. The tasks below are kept for history.

# macOS: bring over what branch 7.2.20-windows added (pad LEDs, pad tap rule)

For a session on the Mac (`mac/stemmixer.mm`, rekordbox 7.2.19 on Apple Silicon,
controllers DDJ-FLX4 and XDJ-RX3). Read `README.md` (macOS section) and
`AGENTS.md` first. Everything below was built and verified on Windows in branch
`7.2.20-windows` (commits `493e21c`, `1edd97f`; Windows code in
`src/stemmixer.cpp`, sections `---- pad LEDs` and `PadTapStem`).

## What the branch did, and what it means for macOS

| Windows change (7.2.20-windows) | macOS |
|---|---|
| Offsets re-derived for rekordbox 7.2.20 (`src/offsets.h`) | Not needed: the Mac build finds rekordbox's internals by symbol name. Only if the Mac rekordbox is updated: run `mac/install.sh` again and check the log for "unexpected"/"disabled" lines |
| Tools: `sigport.py`, `check_evidence.py`, `gdec.ps1`, `live.ps1`, `rbwin.py`, `rbkeys.py`, `port_loop.ps1 -Mode live` | Windows-only (PE/winmm/Win32). The ideas carry over (see "Testing" below), the scripts do not |
| Strips follow the main window while it is dragged (`ShiftStripsWithOwner`) | Not needed: the Mac knobs are NSViews inside rekordbox's window |
| **Pad LEDs**: a stem modifier pad is lit while its stem is at 0 dB or above, dark below (`PadLeds`, `LogOut` in `[Midi]`) | **To do** (task M2-M4) |
| **Pad tap rule**: a lit pad kills the stem, a dark pad (turned down or killed) jumps back to 0 dB; the knob's right-click keeps kill/unkill | **To do** (task M1) |

## Facts established on Windows (reuse them, do not re-guess)

- DDJ-FLX4 pad LEDs are **on/off only**. rekordbox itself sends only `7F`
  (lit) and `00` (off) to them: 300+ logged messages with `[Midi] LogOut=1`,
  e.g. `97 14 7F` / `97 14 00` for PAD FX1 pad 5, hot cues `98 00..04 7F`;
  blinking is done by toggling (`97 74` every ~0.4 s). Sending `01..7F` showed
  no brightness steps on the hardware (user observed). The idle "wave"
  animation dims pads, but that is firmware-only, not reachable over MIDI.
- The LED of a pad is addressed by the **same message as its input**:
  rekordbox's `MidiMappings/DDJ-FLX4.midi.csv` lists PAD FX1 pad 1 as input
  `9010` and output `9010` on deck channel 7 (deck 2: 9) -> `97 10` /
  `99 10`, which are exactly the default `Deck1.VOCAL=97 10` etc. So the LED
  message is `<modifier status> <modifier data1> 7F|00`. The same CSV ships
  inside the Mac app bundle; check `XDJ-RX3.midi.csv` there for the RX3
  (whether it has an output column for the pads you pick).
- rekordbox drives these pad LEDs itself (pad FX slot state). StemMixer must
  **drop rekordbox's own LED messages for the modifier pads**, or the two
  overwrite each other.
- rekordbox resets pad lights at startup and on pad-mode switches, so the
  Windows code resends all LED states once per second besides sending changes
  (every 50 ms check). Demo mode and rekordbox's own constant LED traffic
  coexist with that.
- 3-stem mode (`Enable4Stems` = 0): the BASS pad stays dark.
- Unity (0 dB) = value `kIsoUnity` (128 of 0..255).

## Tasks

### M1 Pad tap rule
- [ ] done
In `HandleMidi`'s tap path (`g_modifierTap == 2`), replace `ToggleStem` with
the Windows rule (`PadTapStem` in `src/stemmixer.cpp`):
`value >= kIsoUnity` -> 0 (killed), else -> `kIsoUnity`. Keep `ToggleStem`
for the panel's stem-name button and the knob's right-click. Decide with the
user whether the Mac default `ModifierTap=1` should become 2 like Windows.
Check: tap a pad at 0 dB -> killed; tap again -> 0 dB; turn it down with the
jog, tap -> 0 dB (not killed).

### M2 Find rekordbox's CoreMIDI output path (evidence first)
- [ ] done
Do not assume the API: list what the binary imports, e.g.
`nm -um "/Applications/rekordbox 7/rekordbox.app/Contents/MacOS/rekordbox" | grep -iE 'MIDISend|MIDIOutputPort|MIDIGetDestination|MIDIEventList'`.
JUCE 8 on macOS 11+ normally creates an output port with
`MIDIOutputPortCreate` and sends with `MIDISendEventList` (UMP, MIDI 1.0
protocol words) and may fall back to `MIDISend` (MIDIPacketList). Write the
imports you find, with the command output, under this task.

### M3 Capture rekordbox's LED messages (LogOut)
- [ ] done
Hook the send function(s) from M2 with the existing `PatchImport` (it patches
`__got`/`__auth_got`/`__la_symbol_ptr` slots that hold the live symbol).
In the hook: resolve the destination's name
(`MIDIObjectGetStringProperty(dest, kMIDIPropertyDisplayName or kMIDIPropertyName)`),
match it against `g_midiDevice` like the input side, remember that
`(port, dest)` pair, and with `[Midi] LogOut=1` log the note messages
(status `0x8n`/`0x9n`) it carries. Run rekordbox with the controller, switch
pad modes, hold a free pad FX pad: the log must show the on/off values the
controller uses (FLX4: expect `7F`/`00`). For the XDJ-RX3 this is how you learn
whether its pads take LED messages at all and on which notes; write the
captured lines under this task.

### M4 Pad LEDs
- [ ] done
- In the send hook, drop rekordbox's note messages whose channel + data1 equal
  a learned note-type modifier (`(mod.status & 0xf0) == 0x90`), the way
  `IsLedKey` does on Windows.
- On a main-thread timer (the panel already has timers; ~50 ms), send
  `mod.status mod.data1 (value >= kIsoUnity ? 7F : 00)` for every learned
  modifier through the remembered `(port, dest)` with the **original** send
  function, only when it changed, plus all of them once a second. BASS dark
  in 3-stem mode.
- `[Midi] PadLeds=0` disables it; add `PadLeds`/`LogOut` to the Mac ini
  handling and to the README macOS section.
- Building UMP for `MIDISendEventList`: one MIDI 1.0 channel-voice word
  `(0x2 << 28) | (group << 24) | (status << 16) | (data1 << 8) | data2`
  (group 0), via `MIDIEventListInit(..., kMIDIProtocol_1_0)` +
  `MIDIEventListAdd`; for `MIDISend` a 3-byte `MIDIPacketList`.
Check with the user at the controller: pads lit at 0 dB, dark when turned
down or killed, correct again within a second after a pad-mode switch; no
flicker from rekordbox fighting the lights (LogOut shows rekordbox's
messages for those pads still arrive, they are just dropped).

## Testing on the Mac

No live harness exists for macOS. The Windows approach that worked: prove
every effect from text (StemMixer log lines such as `deck N: <stem>
killed/on by pad tap`, the LogOut capture), keep the user at the controller
for anything only eyes can see (LEDs), and log every assumption before
relying on it. rekordbox's keyboard shortcuts (Preferences > Keyboard; the
Windows preset files are `KeyMappings/rekordbox_<id>.mappings`) are a safer
way to drive transport than clicking; on Windows single letters are deck
commands (H = Cue deck 2, N = Play deck 2), so never type into the main window.
