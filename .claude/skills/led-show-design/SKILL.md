---
name: led-show-design
description: "The DJ's taste for LEDroom light shows: how to cut a song into sections, which looks fit builds, drops, grooves, breakdowns and fills, and what never to do. Use whenever making, generating, reviewing or correcting a show for a song (tools/show-gen, make_show.py, regions in LEDroom), or when the DJ gives feedback on a region."
---

# LED show design: the DJ's taste

Everything here comes from the DJ's own corrections to generated shows (songs 25433969
and 57081165, December 2026). Song 25433969 was "100% approved" after these rules.
When a rule here and the code in `tools/show-gen/make_show.py` disagree, this file is
the DJ's intent; fix the code.

## How the DJ works with you

- They review in LEDroom and point at regions by ID (copy-ID button in the region
  editor). Every `--write` regenerates all region IDs, so after a rewrite ask for new IDs.
- Most feedback comes as a pasted **"LEDroom region note"** (the note field under the
  region editor, Send copies it). It holds the song ID, region ID, label, layer, bars and
  times, the effect with its settings and colors, its curves, the generator's reason
  ("Generator: ...") and the DJ's note. Act on it directly: the reason line tells you
  which rule in `make_show.py` made the region, so fix that rule.
- Find a region by ID in the show JSON (`%TEMP%/ledroom-show-gen/<songId>/show.json`, or
  the scratchpad copy you wrote), read its `reasons` entry, then change the rule, not
  just the one region, unless the fix is clearly song-specific.
- "Use the knowledge to build something new" means: keep the structure rules below,
  but design fresh looks and colors for the song, not the generator's stock looks.
- There is no trained model yet. The show log (`showExamples` in app_settings) is
  training data for a future own model; never suggest bringing back LLM generation.
- Save new corrections here.

## Reading the song

Inputs: rekordbox's beat grid, phrases and fill-ins, plus Demucs stems
(drums, bass, vocals, other), 3-band energy and 16th-note hits per beat.

- **rekordbox's labels are a starting point, not the truth.** Correct them with the stems.
- **A "drop" under 8 bars right after a build, with no drop after it, is the build's
  peak**: the build runs on through it (song 236069467 bars 14-16).
- **A drop needs kick and bass together** (drums stem > 0.88 and bass > 0.85 over a bar).
  A rekordbox "Chorus" without them is still the build; one that gets them later starts
  its drop there.
- **A single bar without kick and bass between two drops is a down bar** (a dip), not a
  new section.
- **An "Up" right after a drop with kick and bass still in is the drop going on**
  (mash-ups do this).
- **An "Up" with a steady kick but no bass is a groove, not a build.**
- **A "Down" where the kick comes back is a build.**
- **Builds rekordbox cut into several phrases are one build.**
- **A drop bar with 2+ silent beats is a down bar**, even without rekordbox's fill.
  A drop bar where the kick or the bass pauses is also a down bar.
- **A non-silent fill in a drop with the drums still running is not a break**: the drop
  runs through it.

## Overall feel

- **No strobes as a look.** The DJ finds them disturbing over a stretch. Avoid Fest Strobe,
  Alt Strobe, Rainbow Strobe, Stack Strobe, Riser Strobe, Stutter, and Laser at period 0.5
  as section looks.
- **Strobe-like effects and curves sparingly: only into a drop, at a build's end** (the
  DJ, 2026-12-21, after song 39226353: "it can be annoying if strobe like effects or curves
  are made a lot in a song"). One 2-beat Fest Strobe flash (quarter-beat period, faded in
  over the first quarter beat) closes each pre-drop fill. No strobe flashes in fills
  elsewhere, at drop block ends or at the song's end. (On 236069467 the DJ had put them
  at every fill; this rule wins.)
- **Calm, not hectic**, except where the music asks for punch (drops, the heartbeat).
- **Parts that sound alike share looks** (linked copies). Compare stem and band levels,
  not rekordbox labels.
- **Never one look for a long stretch.** A 28-bar groove on one linked look was "too
  lazy". Change something every 4 bars, following what plays.
- Use the direction param (`dir: -1`) to vary a look that repeats.
- **Every song's show unique across the whole library**, not just its set neighbours:
  any two songs can end up next to each other (the DJ's correction, 2026-12-21). After the
  Christmas playlist batch, the DJ found a song "used too much of the same effect" as the
  song before. Each look takes the effect the fewest other songs use (fixed one-shots
  included: impact, fill, drop fill), and the first drop takes one no other song uses
  while one is left. Draw from the catalog's motion variants (Beams / Bars / Dots / Fills /
  Waves / Clouds with In, Out, Fade, Swell, Mix, Duo, Spread, Hue). Skip the Flash, Gate
  and Strobe variants. `make_show.py` does this with `ROLES` pools and `choose()`.
- **Every song a different look, effect-wise** (the DJ is happy with the colors).

## Color families and hits (2026-12-22, asked for by the DJ; awaiting their verdict)
- rekordbox's mood gave 76 of 80 songs crimson and violet. The family now comes from the
  song's energy against the library (calm blues, mid magentas, high reds), four pairs each.
  This replaces the mood rule under "Colors (confirmed)"; its three pairs are still in.
- White hits go on a bar's first real kick; the hats shimmer needs real off-beat hats;
  a groove without a steady kick gets a slow look, not the kick pulse.
- Do not soften the drop rule (drums 0.88, bass 0.85): at 0.82 and 0.8 the build the DJ
  corrected in 236069467 (bars 9-16) reads as a drop again.

## Goals (grilling session with the DJ, 2026-12-22)
- Early stage: the shows play at home only, no gigs yet.
- The shows should **look like a show** (contrast, big builds, hits on accents, movement),
  not just a meter of what plays.
- **The generator must be good alone.** The DJ edits only when a moment does not feel in
  sync with the music.
- Judged both on the app's views and on the real strip.
- **Problem to fix first: timing.** Sections that start a bar early or late, pulses that
  peak between the beats, and moments that "just feel off".
- **Wow factor: movement**, especially light that follows the melody and sweeps that grow
  with the builds.
- **Every song unique across the library stays** (the DJ chose it over fit first).
- **Proof:** automatic checks on every generator change (light lands on the real hits,
  sections start where the music changes, drops brighter than builds, no look unchanged too
  long), then the DJ watches 2-3 songs.

## Quiet parts show what plays (2026-12-22, asked for by the DJ; awaiting their verdict)
- "When nothing is happening, pulsating is bad: show on the strip what is happening."
- Breaks and synth-led or kickless grooves (not the intro, not builds) take still looks only:
  no Fade, Swell, Flash or Gate variant (their envelope pulses on its own). Their
  brightness follows how loud the music bed (other + bass stems) plays every 10 ms
  (`music_facts.sound_curve`: 24 dB under the song's loud parts is dark, falling in 400 ms
  at the fastest), peaking at the role's planned brightness. Each one is its own region,
  not a linked copy, so the curve fits its own music.
- The DJ's room (green walls, 4 wall segments) is a test rig: other venues have other
  stages. Rules must not depend on that room's layout.

## Brightness plan (2026-12-22, from the DJ's own versions; awaiting their verdict)
Measured with the app's renderer as light on the strip (mean of the LEDs, 0-100 %), since
effects differ up to 20 times at the same brightness value. Before this, breakdowns came
out brighter than drops in 53 of 67 songs.
- Read off the DJ's edit of 236069467 and the approved 25433969: intro about 10 %, breaks
  and grooves about 20 %, drops 25-55 %, builds climbing to 45-65 %, outro 15 %.
- The last drop is 20 % brighter than the ones before.
- Pick effects by what the role needs (light, movement, no Swell on beat-driven roles),
  then by how few songs use them. A look that is dim gets more Copies or Size first.
- `node tools/show-gen/run.mjs <songId>` prints the light per phrase: check it.

## Section by section

### Intro and grooves
**The intro is its base look alone, coming up out of the dark** (brightness 0 to 120 over
the intro, no accents or hats on top: the DJ's edit, song 236069467).

Grooves: follow what plays, in 4 to 16-bar chunks, each sound with its own base look:
- kick alone: a restrained beat pulse. The DJ's own tuning (song 236069467, 2026-12-21):
  period 2 beats; on a Bars/Dots Pulse look Tail 255, Amount 255, Copies 31, and on
  bars Size 120 narrowing to 105 over the region; brightness 150 rising to 210
- bass in: a beat-locked pattern with more motion
- synth-led (other stem high, bass low): something slow and flowing
On top, an 8-bar unit on layer 1: one overlay for bars 1-4, another for bars 5-8. Hats
(high band) get a light shimmer.

**Light on the beat, not between** (the DJ, 2026-12-21, song 39226353 intro: "I need to
show red light on the beat"). A Swell envelope peaks halfway through its cycle, so a
2-beat Swell pulse lit beats 2 and 4 and was dark on the downbeat. The kick pulse takes
no Swell look; "Fest Bars Pulse Fade Spread" was made for it (lit on the beat, fading).
The DJ wants a new effect over an app-side switch when no existing look does the job.

### Breakdowns
**Where a breakdown has drums and bass both playing, flash on the beat like a heartbeat**
(Fest Heartbeat, period 1, no overlays muddying it). Drums alone are not enough (the
DJ's word, 2026-12-21). At least 2 bars: a single heartbeat bar looks randomly placed.
Where they are gone, it is a build or a calm break.

## Colors (confirmed)
The per-song palette from rekordbox's mood, moved a step by the kick-and-bass energy
(calm: blue/violet, mid: magenta/blue, high: crimson/violet), is "great" (the DJ,
2026-12-21). Keep it.

### Builds
- **Must clearly feel like a buildup**: something growing from empty to full by the drop
  (a level meter or a spotlight opening, Level/Width automated), getting brighter, color
  moving towards the drop's color, with glitter/twinkle getting denser on top.
- **One region for the whole build**; only silent fills and the last fill cut it.
- **The spotlight/meter only over the build's last 8 bars**, opened as far as the whole
  build has come by then. Before it, the glitter (and vocal glow) over the base look of
  what plays, held low, in up to 8-bar chunks (a long build is never glitter alone).
- **A steady 1-beat period, no speed-ups** (song 236069467: the DJ flattened them all).
  This replaces the earlier speed-up curve from song 25433969.
- **Both looks go dark over the build's last 2 beats**: a pull-back before what follows.
- **The 2 bars before a drop are a pre-drop fill**: held in the accent color for a bar,
  then up to full white, and its last 2 beats a white strobe flash into the drop: the
  song's only strobes. (Once the DJ
  also made Solid stabs on the music's hits there, under a Riser Strobe rising to 65 %
  then cut on the last beat: not generated, the stems do not give the stab rhythm yet.)

### Drops
The DJ's rebuild of song 236069467 (replaces the base-plus-overlay unit):
- **A white hit on layer 0 every 2 bars** (2 beats, about 50 % down to dark), from the
  drop's first beat to its end.
- **Over it on layer 1: 8 bars of an accent look in white, then 8 bars of the drop look**,
  and so on. No base look under everything, no vocal glow over the drop.
- The 8-bar blocks run to their end, no closing strobe flash (the DJ made one; the
  strobes-only-before-drops rule replaced it).
- rekordbox often cuts a drop into 8-bar phrases: the 8-bar blocks start on each phrase,
  and the accent/drop looks keep alternating across the run's phrases.
- **The last phrase of a run of several eases off**: a gentle rise with the vocal glow
  on top. (The DJ also laid a dim quarter-beat Fest Strobe, 30-47 %, on layer 2 there.)
- Drop runs that sound alike get the same looks; a different-sounding run gets others.
- (Seen once, not generated: the drop look's direction flipping each 2 bars, 6 beats
  reversed and 2 forward.)

### Fills
- **In a drop's down bar: never hard black.** Their bar-32 edit is the pattern: full on
  the playing beats, a linear fade 255 to 0 over each run of silent beats, then back to
  full. A quick sparkle-like effect fits, a solid flash does not. **Colors: the ones of
  the drop look right before it**, not a new color. (Some "silent" beats
  still carry hats or snare; the stems cannot tell, so fading is the safe choice.)
- Outside a drop, with silent beats: a stop fill (flash on the playing beats, dark on
  the silent ones).
- No silence: a calm fill-up rise over the fill-in's last 2 beats; the look before plays
  on through its first beats. No strobe (only the pre-drop fill gets one).

### Vocals
- A soft glow on its own layer while the vocal stem sings.
- **Only where the voice really sings** (the DJ, 2026-12-21: a glow over the whole
  line was "too much"). The glow's brightness follows the
  vocal stem's loudness every 10 ms: **up exactly when the voice comes in, never before it**
  (the DJ, 2026-12-22: judged per beat it was up to a beat early), falling with the sound,
  dark in the breaths between lines. Syllables ripple it, they do not blink.
- **Span the whole phrase** when the vocal is only a bar short of either edge: one bar in
  or out looks randomly placed. Skip lines shorter than 2 bars.

### Outro
The groove fades down over the whole outro to the song's end, no dead last bar (the DJ
deleted it) and no closing strobe.

## Colors

- Two main colors per song, saved as the song's palette.
- Pick them for the song's mood. Examples used so far: magenta and blue (stock), and for
  57081165 (The Weeknd x Eurythmics, 5A, warm-up) crimson, violet and amber as an 80s
  noir look.
- **No seasonal themes.** A playlist named after Christmas is a party set, not a Christmas
  show: no red-green Christmas palette.

## Research-backed ideas (not yet confirmed by the DJ)

From a web research pass on 2026-12-21. Use these as defaults where the DJ's rules
above say nothing; the DJ's rules always win. Ask before making one a rule.

### Color from the music's energy and mood
- Energy (arousal) is the strongest link from music to color: more energetic, louder,
  punchier music goes with **more saturated, darker, redder** colors (r about .72
  saturation, .76 redness, -.55 lightness; Whiteford et al. 2018, 34 excerpts).
  Professional stage-lighting technicians pick more red as arousal rises and more blue
  as it falls. Dubstep and heavy music skew dark red; trance and progressive house are
  more saturated and less dark.
- Happy music (valence) goes with **lighter, yellower** colors (r about .48 / .47).
- **Do not map key or major/minor to warm/cool**: no study supports it. If key is used,
  only for keeping a set's colors in one hue family.
- Tempo is a weak modifier at most; never pick hue from tempo alone.
- Palettes of **3-5 colors with a minimum hue gap** between them work better than one
  main color (Music2Palette, 2025).
- Applied here: per section, set saturation and redness from drums+bass energy (cool
  and lighter in intros and breaks, deep red/saturated in drops); use rekordbox's mood
  (high/mid/low) for the song's base hue family.

Tried on 57081165 (2026-12-21, awaiting the DJ's verdict): groove base color =
lerp from cool [90,110,255] to hot [255,0,25] by (drums + bass stem) / 2; the last
drop run keeps the shared base look but gets bigger layer-1 overlays (Beam Burst,
faster Chase Sparkle) and its rise goes to full brightness.

### Pacing over the whole song
- Save the biggest looks for the climaxes; the first drop should not use everything,
  so the last drop can still go higher. Build intensity in waves, wind down between.
- Flashing frantically on every beat and riff is "nauseating" (festival LDs); one
  well-timed change beats constant motion.
- Lighting actions on downbeats read as strongly in time (AuraLuxMuse raters).
- Keep the number of changes per window matched to the music's pace, without
  overwhelming (AuraLuxMuse's "event density").
- Never go fully dark for long; keep some light (safety and the DJ's own rule in drops).
- Chase/effect speeds as beat multiples (period in beats), never fixed milliseconds.

### Pre-drop moment
- Producers often cut everything for a half or full bar before the drop; a light
  pull-back (dim, not black) there makes the drop hit harder. No source gives a length;
  follow the silent beats in the stems.

### Toward an own model (show log)
- Skip-BART (ICLR 2026) learns one hue + brightness per 0.1 s frame from audio
  (OpenL3 embeddings), saturation fixed at 255. Labels were extracted from concert
  video: per frame the mode of the hue histogram and the weighted mean brightness,
  dark pixels ignored. 699 clips from 35 shows; still needed pretraining. Rated 4.35/7
  vs. 4.51 for real shows and 2.67 for an emotion-to-color rule system. No license
  stated for code or data.
- So: 4 hand-made shows cannot train a model. Data can come from videos of DJ sets
  with the same labelling trick, and the effect choice (which WLED look) needs its own
  labels from the show log; color/brightness alone is what video gives.
- AuraLuxMuse (SIGGRAPH Asia 2026) retrieves and adapts expert cue sequences rather
  than generating from scratch; a fit for "reuse approved looks, adapt to the song".

## Technical gotchas

- A region with `periodFit` must also have `period` set (`period = beats / periodFit`);
  playback reads `period` only, otherwise it renders black.
- Linked copies (`parentId`) stretch the parent's automation curves to fit, so a curve
  meant to run across several regions cannot be linked.
- Write with `db.cjs write <show.json>`: it replaces all the song's regions and the
  palette. It is safe while LEDroom runs; the song rereads when opened. It refuses a
  show that breaks the editor's region rules (`region-clash.ts`: no overlap on a layer,
  layers 0-2), so fix the generator, not the check.
