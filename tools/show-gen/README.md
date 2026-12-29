# Show generator

Makes an LED show for one song and writes it into LEDroom, for the DJ to review
and correct. A development tool, not part of the app.

```sh
node tools/show-gen/run.mjs <songId>           # plan only: prints each region and why
node tools/show-gen/run.mjs <songId> --write   # replaces the song's regions in LEDroom
node tools/show-gen/run.mjs <songId> --arrangement # only where the look would change: a plain color a part (add --write to see it in LEDroom)
node tools/show-gen/run.mjs <songId> --analyse # only the analysis, for the editor's "From the music" curves
node tools/show-gen/run.mjs <songId> --marks   # the moments the DJ marked as off (M key)
node tools/show-gen/run.mjs --report           # checks every show in LEDroom, weakest first
```

LEDroom also runs it by itself while developing (`show-auto-gen.service.ts`): every
track rekordbox analyses after the app first started with it (song requests, new set
tracks) gets an arrangement (`--arrangement`: a plain color a part, no effects yet), one at a
time, two minutes after its analysis appears; the DJ checks the edges first. "Arrangement OK" in LEDroom
then makes the full show (`--write --arranged`) on the edges as the DJ left them.
A song a guest asked for gets its full show at once. Tracks
with regions are never touched. Outcomes are in appData `autoShowRuns`; a failed
track is tried three times (then remove it from `autoShowKnown` to try again).

The song id is rekordbox's track ID (the app's `getSong` ID). Writing is safe while
LEDroom runs: an open song shows its new show within a second (Ctrl+Z brings the old one back). Every run's files stay in
`%TEMP%/ledroom-show-gen/<songId>/`: `show.json` holds the regions and a `reasons`
list (why each region looks as it does), the thing to compare corrections against.
The separated stems and spectrograms (200 MB a song) are deleted after the analysis.

## What it reads

1. `analyse.ts` (Electron as Node, the app's own code): rekordbox's beat grid,
   phrases and fill-ins (`.EXT` PSSI), hot and memory cues, and the app's
   structure detection (loudness, bass, silent beats).
2. `deep_analyse.py`: [allin1](https://github.com/mir-aidj/all-in-one) (beats and
   labelled sections, with Demucs stems), then per beat of rekordbox's grid: energy
   in three bands and vocal/drums/bass/other stem levels. `music_facts.py` adds kick and hat
   hits per 16th note (from the drums stem), how far the kicks sit off the beat grid (where they
   start, not where their low end peaks; the song is decoded by ffmpeg first, as the app plays it), which
   stems are only bleed, and the song's energy.
3. `make_show.py`: the rules, cut on rekordbox's phrases and corrected by the stems.
   Phrases rekordbox put a beat early throughout a song are moved onto the bars; where its
   count slips on the way (1 or 2 beats, 1 or 2 bars), they move to where the drums and bass
   change (`slips`). Drums or
   bass more than 25 dB under the loudest stem count as not playing. The intro is one look in
   one region, rising from half its light: the one the fewest other songs open with (`intros` of
   `db.ts used`), the other way or in swapped colors when it comes round again. The outro fades until the music has ended.
   A Chorus bar is a drop only with kick (drums stem) and bass together: a Chorus
   without them is still the build, one that gets them later starts its drop there
   (at its first bar with both, or with the kick and both over the next 4 bars together),
   (or a bar earlier, where the kick came in and the music changed under a slightly softer bass; a
   song left with no drop at all is cut again with limits from its own fullest Chorus),
   and a single bar without them between two drops is a dip (stop fill). An Up right after
   a drop with kick and bass still in is the drop going on (mash-ups), after a break or a build
   it is a drop; an Outro or Intro in the middle of a mash-up is a groove or a break, never a drop.
   A half-time beat (kick about once a bar) under full drums and bass is a drop too, in a Chorus also under
   a voice and with a softer bass (over 0.6): its looks and a break's heartbeat run at half speed. An Up with a
   steady kick but no bass is a groove, not a build, and so is a kick running on after a drop
   towards a break or the outro. A drop bar where the kick or
   the bass pauses is a down bar. Builds
   rekordbox cut into several phrases become one; a Down where the kick comes back is
   a build too. **The show's shape comes from each song's own patterns, no fixed template**:
   breaks and grooves are first cut anew as one row (arrange(), step 1), on phrase ends and where the
   voice or an instrument comes in or goes out; all layers keep to those edges, the effects (step 2) add none.
   Where that does not fit what plays, a doubt is kept with the show, and LEDroom lists the song
   under "Check the arrangement" in the playlist picker until it is edited or approved.
   Parts that sound alike anywhere in the song (`likeness()`: levels, rhythm, melody, voice and synth curves; from `AKIN`, a limit per kind) get the look of
   the first of them, an outro like the intro the intro's. Under 0.9, what the later one adds shows on top:
   the voice's glow, or for the drums, bass or synth a soft second look (no white hits). Builds, drops and breaks are only like their own kind.
   In builds and drops the motif (how many bars the kick/hat/bass/lead hits take to repeat) cuts
   units of half a motif, labelled A/B/C by their pattern; B answers A with A's look,
   colors swapped, the other way. Intro and a loud "Up" after it: groove, by what plays
   (kick alone: a restrained pulse; bass in: beat-locked motion; synth-led: slow flow), an
   accent look flashing softly on the lead's riff on top. Up: a build growing with what
   rises (a drum roll; a riser, which the opening follows where it really swells, but not
   with Stripes; the voice)
   from where it starts climbing (at most 16 bars: of a longer Up, a verse rekordbox calls Up
   too, only the climb from the biggest change of the music in its last 16 bars is the build,
   and what plays before it is a groove or a break of its own); a voice in it glows at half its light, so the drop stays
   brighter. Only silent fills
   and the last one cut a build; the pre-drop fill is rekordbox's own fill-in, and every drop, straight out of
   the intro too, gets a lead-in: one look growing from dark to white, another effect for each drop. Chorus: led
   by the voice, the lead or the bass, without white hits on top (the DJ, 2026-12-28).
   The direction never follows the music (the DJ, 2026-12-29). In drops, bass
   grooves and still looks the look's Size follows what leads (the voice's loudness, the notes
   of the lead or the bass; `size_curve`, off with `SHOW_GEN_SIZE=0`), only on looks that move
   without pulsing; the first bar of a drop is never smaller than the look itself. A phrase where
   kick and bass ease off rises gently instead. Runs that sound alike (stem and band levels)
   share looks. Each part of a drop keeps one base look: neighbouring phrases that sound alike, with no
   fill between them, are one part of 16 bars at most. Every 8 bars that look runs the other way, or in
   swapped colors where it pulses (the DJ, 2026-12-29: a change, but not another effect); after 16 bars
   the next part takes its sound's other look, then it comes back. A down bar in between does not start
   the count again.
   Down: a calm break; bars where drums and bass both play beat like a heart
   (Fest Heartbeat, nothing on top). Breaks, heartbeats and outros are cut where what plays
   changes, and never run over 16 bars on one look: every other part answers (colors swapped,
   or the other way), and a break part that sounds clearly different takes the break's other look. Glitter and hat looks
   are still planned (dense hats in a build or groove, a long drop's last 8 bars), but `thin_out()` takes them all
   out at the end: at most one look on top of a part's own (the DJ, 2026-12-28). Fill-ins with silent beats: in a drop quick
   sparkles in the drop's colors fading out over those beats (never a hard black), a stop fill elsewhere,
   the beats where only the drums stop dimly following the synth; without silence, one fill-up, but none in a drop
   while the drums keep going, over the whole last bar when kick and bass leave a drop there;
   two bars or more of a drop without its kick are one rise, and at its
   end they belong to the break or build after it. A drop bar with 2+ silent beats is a down bar even
   without rekordbox's fill. No strobes (the DJ finds them disturbing). A
   vocal glow on layer 3 while the vocal stem sings, over the whole phrase when
   it is only a bar short of either edge; none where its loudest bar stays under 0.7
   (`SHOW_GEN_VOICE_PEAK`): a pad in the vocal stem. At the end neighboring regions with the
   very same look and curves become one (`join_alike`).

   **Every song its own effects.** The main looks (groove, accents, drop, breaks, vocal)
   draw from every effect the app can draw (Fest and Beat, about 250), the one-job roles
   (build, glitter, fills) from short lists; no Strobe, Flash, Gate, Blink or rainbow
   looks. Variants of one effect count as one. Looks the timing check finds between the beats
   are left out and the show made again (up to 8 times).
   Any effect may play in any kind of part; only its light and timing are checked: `light.ts` draws every effect with the app's own
   renderer and writes `profiles.json` (light, movement), and an effect must come near the
   role's light (`LIGHT` in `make_show.py`), move or pulse, and on beat-driven roles not be
   a Swell (dark on the beat) or go on and off more than 1.5 times a beat (`blinks` in
   `profiles.json`, measured in two colors): that reads as a strobe. A drop look whose LEDs
   hardly change (`swing` under 0.4, in two colors) is left out: it reads as a still wall. Its
   Size and Copies go up when it is too dim, and its brightness is set to the role's light; the last drop is 20% brighter.
   **Fit to the music.** For the beat looks (kick pulse, bass groove, drop, accents) the six
   most varied candidates are scored by how well their light over a cycle (`env` in
   `profiles.json`), or for a steady moving look its movement (`flux`), follows the kick
   over the section: correlation per sixteenth. The best one wins when it fits 0.05 better
   than the most varied one; a drop look must give 85% of the drop's light. The timing check
   prints the result as `hitFit` (on the Christmas batch: 0.32 without fit, 0.59 with it, no
   look off the beat, no more dim drops; Swing looks with a Fade envelope are left out of beat
   roles, they peak between the beats in color). `SHOW_GEN_FIT_TOP=1` turns it off,
   `SHOW_GEN_DEBUG=1` prints each choice, `--reuse` re-runs a song in seconds.
   A build climbs to 65% light at most (`BUILD_TOP`): looks that fill the whole strip end dimmer.
   Its look opens with its first slider, Stripes with their Duty (`OPENS`): they get thicker, not more.
   When the timing check still finds a drop no brighter than its build, the show is made again
   with builds 15% dimmer (`SHOW_GEN_BUILD`).
   Drops aim 15% over their planned light (`SHOW_GEN_DROP_LIFT`): fit's pulsing drop looks dip
   between the kicks, and at the plan 7 of 9 drops came out a hair under their builds. The
   calm roles (flow, break, vocal, hats, glitter; not the build) skip a look that _looks_ like
   one already in the show or the song before: profiles closer than `SHOW_GEN_SIMILAR` (0.25)
   by their shapes, light curve, movement curve, motion and dip, with the sliders they get. In a simulated batch of the Christmas
   playlist this put looks within a song 28% further apart and to the song before 67%.
   **Another look of the same effect in every song.** `light.ts` also tries 60 slider settings of each effect
   and keeps those that look clearly different (`ownSettings`; 1,100 looks from 244 effects). A role plays the
   setting the fewest other songs play (`settings` of `db.ts used`), so an effect may come back without the
   look coming back. In simulated libraries of 32 songs 14% of the drop looks looked like one of another song,
   not 90%; grooves 12%, not 51%; breaks 38%, not 97% (2026-12-29, when only calm effects played in breaks).
   `SHOW_GEN_OWN=0` turns it off. It takes no effect of the song before if it can, then a look no song has yet,
   then what the DJ picked in LEDroom's Versions for that kind of part (`PICK`: like six songs fewer; an effect
   they picked is always allowed there, one they refused is not held against it) and what few songs use. The effects of every approved song count like
   picks for the kind of part they play in (`approved` of `db.ts used`; parts without a name go by the music
   under them), and not as used up. Read anew for every show, so each song approved teaches the next one.
   **Shapes by the riff.** Where a drop or bass groove look has Copies and no size curve, each bar shows as many
   shapes as the riff has notes in it (`count_curve`, off with `SHOW_GEN_COUNT=0`): changed on bar lines only.
   Generate a playlist in its order, one song after the other. The last 12 songs weigh 1,
   1/2, 1/3, ... from the latest; once a show takes a look from one of them, that song's
   other looks weigh four times, so a show never brings back an earlier song's whole look. A song seed breaks ties, so a re-run on an
   unchanged library gives the same show. The DJ's edits count too
   (`taste`: an effect they add ranks as if fewer songs used it, one they remove as if more
   did). The two colors come from the song's energy (tempo, brightness of the sound, drum
   hits, share of loud parts) ranked among all analysed songs
   (`show-gen-library.json` in LEDroom's data folder): the calmest third blues, the middle
   magentas, the top reds, and in each a pair no other song has, as far from theirs as it gets (`song_colors.py`).
   `show.json`'s `design` lists every pick.
   `DOUBT` lines name drops and beat grids the analyses disagree on: look there first.
   After the plan, `light.ts show` prints how much light each phrase really gets.

4. `db.ts`: writes the regions and the song's two colors into LEDroom's database.
   It also keeps the show as generated (`generatedShows:<song id>` in `app_settings`, with the reasons), so
   the show log saves it next to the DJ's corrected version: a correction pair. An edited
   show it replaces is kept with its generated one in `showCorrections`, a hand-made one too.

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

## The sliders of Versions

LEDroom's Versions give an effect other sliders in every song too, from `src/frontend/utils/own-settings.ts`.
After new firmware or a change to how the app draws effects, make it again: run the generator once for any
song, then `node <work folder>/light.cjs settings %TEMP%/ledroom-show-gen/profiles-<hash>.json
src/frontend/utils/own-settings.ts` (with `NODE_PATH` set to the repo's `node_modules`) and format it with Prettier.

## Show report

`--report` runs the timing check on every show as it is in LEDroom now, the DJ's edits included,
and changes none of them. It prints the 15 weakest and writes every finding to
`%TEMP%/ledroom-show-gen/report/report.md`. The score (`report.mjs`) counts drops no brighter than
their build and looks off the beat most, then long stretches without a change, then music changes
the light misses. It uses the analyses of earlier runs: a song without one is listed as not checked.
A score says where to look first, not whether the DJ will like the show.

## Another show of a song

`node tools/show-gen/run.mjs <songId> --write --again`, or "Another show" in LEDroom's "Pick looks": a new
show on the same parts of the song, without the effects of its last three. It takes seconds when the
analysis is still there. The stretches the DJ worked on stay as they are (`keep.ts`): where a region or
what lies over it is no longer as generated, and the looks they picked again in Versions ("now"). A
show made by hand is never replaced. In LEDroom it comes as one undo step.

`--marked` instead of `--again`, or "Change them" beside the off marks: the other way round. Only the
parts the DJ marked as off (M key), and those with the same look, get other effects.

## Making all shows again

`node tools/show-gen/run.mjs --remake` (with `--arrangement`: as plain colors) makes every generated show again that the DJ has not
edited or approved (after a backup next to the database). Songs with an older analysis are analysed again,
a minute or two each on the GPU; after a stop, run it again: it starts
over, but the analyses already made are reused.

To go back to a backup: quit LEDroom, delete `ledroom-timeline.db-wal` and `ledroom-timeline.db-shm`
if they are there (they belong to the newer database), then copy the backup over `ledroom-timeline.db`.

## The whole library at once, on another computer

A computer with NVIDIA cards and Docker (a NAS) can analyse every song once. LEDroom then has the
curves "From the music" for all of them, and making a show takes seconds.

1. `node --env-file=.env tools/show-gen/library.mjs pack <folder>` puts the songs and a Docker
   project into the folder, which can be a network share. The folder grows to about 110 GB for
   1,000 songs (26 GB of songs, the rest stems). Song IDs behind it pack only those, for a trial.
   When that computer has the songs already, add `--songs-there`: only what LEDroom knows of them
   is packed, and `MUSIC=<its music folder>` goes into `.env` there. A song is found by its folder,
   name and size.
2. There, in that folder: `docker compose up --build`. It uses all cards, two songs at once on each
   (`PER_CARD=3 docker compose up` for three). Stopped, it goes on where it was; `failed.txt`
   says which songs failed and why. Files belong to root unless `PUID` and `PGID` are set.
3. `node --env-file=.env tools/show-gen/library.mjs unpack <folder> <stems folder>` takes the
   analyses over into LEDroom and copies the stems (FLAC, about 80 GB for 1,000 songs).

A song whose beat grid or file changed since is analysed again here.
