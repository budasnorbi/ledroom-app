# Show generator

Makes an LED show for one song and writes it into LEDroom, for the DJ to review
and correct. A development tool, not part of the app.

```sh
node tools/show-gen/run.mjs <songId>           # plan only: prints each region and why
node tools/show-gen/run.mjs <songId> --write   # replaces the song's regions in LEDroom
```

The song id is rekordbox's track ID (the app's `getSong` ID). Writing is safe while
LEDroom runs; open the song afterwards to see it. Every run's files stay in
`%TEMP%/ledroom-show-gen/<songId>/`: `show.json` holds the regions and a `reasons`
list (why each region looks as it does), the thing to compare corrections against.

## What it reads

1. `analyse.ts` (Electron as Node, the app's own code): rekordbox's beat grid,
   phrases and fill-ins (`.EXT` PSSI), hot and memory cues, and the app's
   structure detection (loudness, bass, silent beats).
2. `deep_analyse.py`: [allin1](https://github.com/mir-aidj/all-in-one) (beats and
   labelled sections, with Demucs stems), then per beat of rekordbox's grid: energy
   in three bands, vocal/drums/bass/other stem levels, and hits per 16th note.
3. `make_show.py`: the rules, cut on rekordbox's phrases. Intro and a loud "Up" after
   it: groove. Up: build, then a riser where the bass stem drops out. Chorus: drop
   looks (the loudest third get the peak look; off-beat hats pick the half-beat
   look); impact only where a drop starts. Down: break. Fill-ins where rekordbox
   heard them: a stop fill when the music goes silent, else a rising strobe. A vocal
   glow on layer 3 while the vocal stem sings in choruses and breaks.
4. `db.ts`: writes the regions and the song's two colors into LEDroom's database.

## Python setup (once)

allin1 needs NATTEN 0.17, which has no Windows build; `natten_shim.py` stands in for
the four functions allin1 uses (pure PyTorch, with a self-check:
`python natten_shim.py`). madmom must come from git for Python 3.12.

```sh
python -m venv --system-site-packages .venv-showgen   # reuses an installed CUDA torch
.venv-showgen/Scripts/python -m pip install allin1 librosa "git+https://github.com/CPJKU/madmom"
export SHOW_GEN_PYTHON=$PWD/.venv-showgen/Scripts/python   # PowerShell: $env:SHOW_GEN_PYTHON=...
```

allin1 runs on the GPU (`device="cuda"` in `deep_analyse.py`); about 30 s a song on
an RTX 4060, plus a one-time model download.
