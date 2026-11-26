# Port StemMixer from rekordbox 7.2.19 to 7.2.20

Branch: `7.2.20-windows` (from `7.2.19-windows`). Static part only: re-find every
value in `src/offsets.h` for 7.2.20 until `py tools/check_offsets.py` exits 0.
The live test is done later by the user; do not install anything.

## Read first

- `AGENTS.md`, especially **"Evidence rules for offsets (no guessing)"** and **"Git"**.
  They are mandatory for every step below.
- `README.md` "How it works (reverse-engineering notes)": how each 7.2.19 value was found.
- `.hermes/plans/2026-11-25_135234-port-rekordbox-7-2-19.md`: the previous port,
  including the corrections note at the top (the mistakes not to repeat).

## Setup (already done)

- 7.2.20 `rekordbox.exe` (7.2.20.0354) is extracted, not installed, at
  `work/rb7220/app/rekordbox.exe`. `.env` has `RB_EXE` pointing at it, so every
  `tools/` script analyses 7.2.20 by default.
- The 7.2.19 exe stays at `D:\Apps\rekordbox 7.2.19\rekordbox.exe`. To look at the
  old version in the same terminal, set the environment variable for that command
  only (real environment variables win over `.env`):
  PowerShell `$env:RB_EXE='D:\Apps\rekordbox 7.2.19\rekordbox.exe'; py ...; Remove-Item Env:RB_EXE`
- Baseline: `py tools/check_offsets.py` on 7.2.20 = **45 checks failed, 6 passed**.
  The whole image moved (function bodies shifted, `.data` globals moved), so every
  RVA has to be re-found, not just a few.

## Method that works for a moved image

1. Take the 7.2.19 function/global, look at its bytes and at what references it
   (strings, callers, vtable slot, RTTI owner) in the **old** exe.
2. Find the same thing in the **new** exe: the same string xref, the same RTTI class
   (`rb.vtables_for`), the same unique byte pattern (`py tools/pat.py`, without the
   RIP-relative displacements, which change), the same caller structure.
3. Pin the new RVA and, where the struct layout could have changed, re-check field
   offsets and slot indices against several accesses (rule 4).
4. Run the checker, commit that value with its evidence (rules 1, 3, 5).

## Tasks (tick when committed; one value or one tight group per commit)

Each task names the checker lines it must turn green.

- [x] 1. IPlayer iso/mute: `kRvaPlayerIfaceVtbl`, `kRvaSetPartIso`, `kRvaSetPartMute`,
      slot indices 82/83, `kSetPartIsoBytes`, `kIfaceCore`, `kCoreSource` (RTTI `DjPlayerUnit`).
- [x] 2. Deck factory + graph: `kRvaCreateDeckPlayer` (+ prologue bytes), `kGraphPlayers*`,
      `kRvaStreamingSenderVtbl`, `kSenderInner`.
- [x] 3. Settings: `kRvaSettingsInstance`, `kSettingsPropertySet`.
- [ ] 4. Mixer layout: `kRvaMixerGapImm` (`mov ecx,0x70`), `kRvaMixerPanelVtbl`,
      `kSlotResized` (39 in JUCE 8.0.8; check the JUCE version string first),
      `kRvaMixerPanelResized`, `kMixerBoxRect`, `kMixerDeckRects`.
- [ ] 5. Zoom waveform patch sites: `kRvaZoomStemGate`, `kRvaZoomFullMixPath`,
      `kRvaZoomPartRead` (+ byte arrays) and the register/stack contract in AGENTS.md
      (rule 6); `kIfaceState`; stem helpers `kRvaStemMode`, `kRvaStemCount`, `kRvaStemPartReady`.
- [ ] 6. Waveform widget/tile/image: `kRvaWaveWidgetCompVtbl`, `kRvaWaveDataZoomVtbl`,
      `kRvaVisibleTiles`, `kRvaOperatorNew`, `kRvaTileCtor/Init/Render`, `kRvaSpinLockEnter`,
      all `kWidget*` / `kImg*` / `kTexture*` field offsets.
- [ ] 7. Import + database: `kRvaImporter`, `kRvaImportPaths`, `kRvaAppSettings`,
      `kRvaLibraryProtected`, `kRvaMainDb`, `kRvaDbQuery`, `kRvaString*`, `kRvaVar*`.
- [ ] 8. MIDI + gain table: `kRvaIatMidiInOpen` (the checker prints the new import
      thunk), `kRvaIsoGainTable`.
- [ ] 9. Bump version strings (`7.2.19` -> `7.2.20` in `src/`, `tools/`, `install.ps1`,
      `.env.example`, `README.md`, `AGENTS.md`), header comment of `offsets.h`.
- [ ] 10. `src\build.bat` builds without warnings; `py tools/check_offsets.py` exits 0.

## Done when

- Checker: `checks failed: 0`, clean build.
- Every committed value has its evidence in the commit message.
- Values that could not be found are listed here as `UNKNOWN` with what was tried.
- Nothing pushed, nothing installed.
