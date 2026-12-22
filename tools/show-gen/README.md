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
   in three bands and vocal/drums/bass/other stem levels. `music_facts.py` adds kick and hat
   hits per 16th note (from the drums stem), how far the kicks sit off the beat grid, which
   stems are only bleed, and the song's energy.
3. `make_show.py`: the rules, cut on rekordbox's phrases and corrected by the stems.
   A Chorus bar is a drop only with kick (drums stem) and bass together: a Chorus
   without them is still the build, one that gets them later starts its drop there,
   and a single bar without them between two drops is a dip (stop fill). An Up right after
   a drop with kick and bass still in is the drop going on (mash-ups); an Up with a
   steady kick but no bass is a groove, not a build. A drop bar where the kick or
   the bass pauses is a down bar. Builds
   rekordbox cut into several phrases become one; a Down where the kick comes back is
   a build too. Intro and a loud "Up" after it: groove, cut in 4 to 16-bar chunks by
   what plays (kick alone: a restrained pulse; bass in: beat-locked motion; synth-led:
   slow flow), with an 8-bar accent unit on top. Up: a chill build, a level
   meter or spotlight opening from empty to full by the drop, pulsing on the beat, glitter
   getting denser on top; in every 8 bars from its start the pulse goes twice as
   fast from halfway and four times from three quarters, then drops back (a shorter
   last block: four times from halfway). Only silent fills and the last one cut a
   build. Chorus: a run of drops gets one base look
   (every other phrase reversed) and a repeated 32-beat unit on layer 1 (one overlay
   for bars 1-4, another for 5-8); its last 32 beats rise gently instead. Runs that
   sound alike (stem and band levels) share looks; impact where a drop starts.
   Down: a calm break; bars where drums and bass both play beat like a heart
   (Fest Heartbeat, nothing on top). Fill-ins with silent beats: in a drop quick
   sparkles in the drop's colors fading out over those beats (never a hard black), a stop fill elsewhere; without silence, one fill-up, but none in a drop
   while the drums keep going. A drop bar with 2+ silent beats is a down bar even
   without rekordbox's fill. No strobes (the DJ finds them disturbing). A
   vocal glow on layer 3 while the vocal stem sings, over the whole phrase when
   it is only a bar short of either edge.

   **Every song its own effects.** Each role (groove pulse, build, drop base, drop
   accents, fills, ...) has a pool of catalog effects (no Strobe, Flash or Gate looks).
   Only effects that suit the role count: `light.ts` draws every effect with the app's own
   renderer and writes `profiles.json` (light, movement), and an effect must come near the
   role's light (`LIGHT` in `make_show.py`), move or pulse, and on beat-driven roles not be
   a Swell (dark on the beat). Its Size and Copies go up when it is too dim, and its
   brightness is set to the role's light; the last drop is 20% brighter.
   Of those it takes the one the fewest other songs in LEDroom use (`db.cjs used`, written to
   `used.json`), and the drop picks first. A song seed breaks ties, so a re-run on an
   unchanged library gives the same show. The DJ's edits count too
   (`taste`: an effect they add ranks as if fewer songs used it, one they remove as if more
   did). The two colors come from the song's energy (tempo, brightness of the sound, drum
   hits, share of loud parts) ranked among all analysed songs
   (`show-gen-library.json` in LEDroom's data folder): the calmest third blues, the middle
   magentas, the top reds, and in each the pair the fewest songs use.
   `show.json`'s `design` lists every pick.
   `DOUBT` lines name drops and beat grids the analyses disagree on: look there first.
   After the plan, `light.ts show` prints how much light each phrase really gets.
4. `db.ts`: writes the regions and the song's two colors into LEDroom's database.
   It also keeps the show as generated (appData `generatedShows`, with the reasons), so
   the show log saves it next to the DJ's corrected version: a correction pair. An edited
   show it replaces is kept with its generated one in `showCorrections`.

## Python setup (once)

allin1 needs NATTEN 0.17, which has no Windows build; `natten_shim.py` stands in for
the four functions allin1 uses (pure PyTorch, with a self-check:
`python natten_shim.py`). madmom must come from git for Python 3.12.

```sh
python -m venv --system-site-packages .venv-showgen   # reuses an installed CUDA torch
.venv-showgen/Scripts/python -m pip install allin1 librosa "git+https://github.com/CPJKU/madmom"
```

allin1 runs on the GPU (`device="cuda"` in `deep_analyse.py`); about 30 s a song on
an RTX 4060, plus a one-time model download.
