---
name: led-show-design
description: "The DJ's taste for LEDroom light shows: how to cut a song into sections, which looks fit builds, drops, grooves, breakdowns and fills, and what never to do. Use whenever making, generating, reviewing or correcting a show for a song (tools/show-gen, make_show.py, regions in LEDroom), or when the DJ gives feedback on a region."
---

# LED show design: the DJ's taste

The DJ's own rules, from their corrections to generated shows (December 2026). When this
file and `tools/show-gen/make_show.py` disagree, this file is the DJ's intent: fix the code.
How the generator implements them is in `tools/show-gen/README.md`; research that is not the
DJ's rule is in `references/research.md`.

One rule per topic. When the DJ corrects something, replace the rule it changes; do not add
the new one next to the old.

## Goals
- Early stage: the shows play at home only, no gigs yet. Judged on the app's views and on
  the real strip.
- The shows should **look like a show** (contrast, big builds, hits on accents, movement),
  not a meter of what plays.
- **The generator must be good alone.** The DJ edits only where a moment does not feel in
  sync with the music.
- **Timing first:** sections that start a bar early or late, pulses that peak between the
  beats, moments that "just feel off".
- **Wow factor: movement**, especially light that follows the melody and grows with builds.
- **Proof:** automatic checks on every generator change (light on the real hits, sections
  start where the music changes, drops brighter than builds, no look unchanged too long),
  then the DJ watches 2-3 songs.

## How the DJ works with you
- They review in LEDroom and point at regions by ID. Every `--write` makes new region IDs,
  so after a rewrite ask for new ones.
- Most feedback comes as a pasted **"LEDroom region note"**: song and region ID, label,
  layer, bars, effect, curves, the generator's reason ("Generator: ...") and the DJ's note.
  The reason names the rule that made the region: fix that rule, not only the one region,
  unless the fix is clearly song-specific. Regions and reasons are in
  `%TEMP%/ledroom-show-gen/<songId>/show.json`.
- While a show plays, the DJ presses **M** where a moment feels off. LEDroom keeps the song
  time with the regions on air and their reasons (appData `offMarks`); the toolbar's
  "N off" button copies them as a pasted "LEDroom off marks" note (Shift+click clears).
  Read them directly with `node tools/show-gen/run.mjs <songId> --marks`. Treat each mark like a
  region note.
- There is no trained model yet. The show log (`showExamples`) is training data for a
  future own model; never suggest bringing back LLM generation.

## Reading the song
rekordbox's phrases and labels are a starting point, not the truth: correct them with the
stems (drums, bass, vocals, other).
- **A drop needs kick and bass together** (drums stem > 0.88, bass > 0.85 over a bar). Do
  not soften it: at 0.82 the build the DJ corrected in 236069467 (bars 9-16) reads as a drop.
  A "Chorus" without them is still the build; one that gets them later starts its drop there.
  Where a drop starts, its first 4 bars together may meet the limits instead of its first bar
  alone (*awaiting the DJ's verdict*).
- **A half-time drop is a drop** (dubstep, trap): kick about once a bar for 4 bars, drums and bass at
  the same limits, no voice leading (the DJ, 2026-12-27). In rekordbox's Chorus also under a voice and
  with a bass that rests between its notes (over 0.6): 39226353 bars 73-89. **The light moves with the
  slow beat** (the DJ, 2026-12-28): looks and heartbeat at half speed, one white hit a bar, on its kick.
- **A "drop" under 8 bars right after a build, with no drop after it, is the build's peak**
  (236069467 bars 14-16).
- **A single bar without kick and bass between two drops is a down bar**, not a new section.
  So is a drop bar with 2+ silent beats, or where the kick or the bass pauses.
- **An "Outro" right after a build, with kick and bass in for most of its bars, is the last drop**;
  the outro is what fades after it (136719516 bar 81, a hot cue). After a drop or a break it stays
  the outro. *Awaiting the DJ's verdict.*
- **An "Outro" or "Intro" in the middle of the song** (mash-ups) is never a drop, with full kick and
  bass either (the DJ, 2026-12-28): a calm groove or break by what plays there. Only the closing outro
  phrases fade, as one fade.
- **Neighbouring parts that clearly sound different do not share one look** (114538624 bar 53: a voice
  without a kick kept the groove's look): two grooves or break parts get different effects, not only
  swapped colors (the DJ, 2026-12-28).
- **A last "Up" with no drop after it is no build**: nothing follows to climb to (193442525 bar
  154). *Awaiting the DJ's verdict.*
- **Two or more bars without a kick at a drop's end belong to the break after it**, unless they
  are silent (*awaiting the DJ's verdict*).
- **A non-silent fill in a drop with the drums running is no break**: the drop runs through.
- **An "Up" right after a drop with kick and bass still in is the drop going on** (mash-ups).
- **An "Up" with a steady kick but no bass is a groove, not a build.**
- **A "Down" where the kick comes back is a build.** Builds rekordbox cut into several
  phrases are one build.

## Every song its own show
- **Every song unique across the whole library**, effect-wise and in structure: any two
  songs can end up next to each other. The DJ chose this over fit.
- **Effects from the whole catalog** (about 250), picked by what the role needs, then by
  how few songs (the last generated ones first) use them. Variants of one effect (In, Out,
  Fade, Mix, Duo, Spread, Hue...) count as the same effect.
- **Structure from the song's own patterns, no template** (the DJ, 2026-12-23: "don't keep
  the structure, re-invent based on the patterns in the music"). Looks change where the
  music's pattern changes (its motif, 2-4 bar units, a call and its answer); accents land
  on the riff of what leads (lead, bass or voice); movement turns with the melody; a build
  grows with what really rises in it. *Awaiting the DJ's verdict.*
- **Parts that sound alike share looks.** Compare stem and band levels, not labels.
- **The song's patterns on more than brightness** (the DJ, 2026-12-27): a look's size follows
  the voice, the lead's or the bass's notes. *Awaiting the DJ's verdict.*
- **Never one look for a long stretch** (a 28-bar groove on one look was "too lazy"); a long
  intro is the exception, and neighbors on the very same look are one region. After 32 bars
  a break or groove takes another look, then comes back (193442525 stood 73 bars of break on one).
  *Awaiting the DJ's verdict.*

## Feel
- **No strobe looks.** The DJ finds them disturbing: no Strobe, Flash, Gate, Stutter,
  Blink or Theater looks, no rainbow looks.
  Measured too, not only by name: a beat look may go on and off 1.5 times a beat at most.
- **One short flash into each drop, and no other strobe-like moment** (after 39226353:
  "it can be annoying if strobe like effects or curves are made a lot"). A 2-beat white
  Fest Strobe at a quarter-beat period, faded in over its first quarter beat, ends the
  pre-drop fill, also before a drop straight out of the intro (the DJ, 2026-12-28).
  None in other fills, at drop ends or at the song's end.
- **Calm, not hectic**, except where the music asks for punch (drops, the heartbeat).
- **Light on the beat, not between** (39226353: "I need to show red light on the beat").
  A look that pulses must peak on the beat; a Swell peaks halfway and is out. The DJ
  prefers a new effect over an app-side switch when no existing look does the job.
- **Quiet parts show what plays** ("when nothing is happening, pulsating is bad"). Breaks
  and synth-led or kickless grooves take still looks, never a pulse of their own, their
  brightness following how loud the music bed plays. *Awaiting the DJ's verdict.*
- Rules must not depend on the DJ's room (green walls, 4 wall segments): it is a test rig.

## Brightness
Measured as light on the strip (mean of the LEDs), since effects differ up to 20 times at
the same brightness value. *Awaiting the DJ's verdict.*
- From the DJ's edit of 236069467 and the approved 25433969: intro about 10 %, breaks and
  grooves about 20 %, drops 25-55 %, builds climbing to 45-65 %, outro 15 %.
- Drops brighter than builds and breakdowns on average; a drop's first bar may be dimmer than the
  build's brightest one (left so by the DJ on 2026-12-28, who watches first). The last drop 20 % brighter than the others
  where there is room: earlier drops are not dimmed for it (the DJ, 2026-12-27).
- `node tools/show-gen/run.mjs <songId>` prints the light per phrase: check it.

## Colors
- **Two colors per song**, saved as its palette. The family from the song's energy against
  the library: calm blues, mid magentas, high reds. The DJ called the energy-moved colors
  "great" (2026-12-21); the family now comes from library energy, as rekordbox's mood put
  76 of 80 songs in one family. *The energy family awaits the DJ's verdict.*
- **No seasonal themes:** a playlist named after Christmas is a party set, no red-green.

## Section by section

### Intro
**One look alone over the whole intro, in one region, rising from half its light** (the DJ on
249627288, 2026-12-28: out of the dark was "too pale", and cut into 2-bar regions they looked
for what had changed). No accents, hats or vocal glow on top;
up to the flash where a drop follows. A long intro that stays the same
is fine, do not cut it up.
**An opening of the song's own:** the look the fewest other songs open with; one that comes
round again runs the other way or in swapped colors.

### Grooves
Follow what plays, each sound its own base look: kick alone a restrained beat pulse, bass
in a beat-locked pattern with motion, synth-led something slow and flowing. The DJ's own
kick pulse tuning on a Bars/Dots Pulse look (236069467): period 2 beats, Tail 255, Amount
255, Copies 31, on bars Size 120 narrowing to 105, brightness 150 rising to 210. Real
off-beat hats get a light shimmer.

### Builds
- **Must clearly feel like a buildup**: something growing from empty to full by the drop (Stripes
  get thicker, from nearly dark to full, whatever the riser does: the DJ, 2026-12-28), getting
  brighter, its color moving to the drop's, glitter getting denser when the hats do.
- **One region for the whole build**; only silent fills and the last fill cut it. A build is
  the climb, 16 bars at most: a longer "Up" is a verse first, shown by what plays (102289054
  had 29 bars of one build look over voice, groove and roll). *Awaiting the DJ's verdict.*
- **A steady period, no artificial speed-ups** (the DJ flattened them all on 236069467).
  The light only speeds up where the music does.
- **The pre-drop fill**: held in the accent color, then up to full white, ending in the
  one flash into the drop.

### Drops
- **A white hit on every drop's first beat** (the DJ, 2026-12-28), the later ones on the riff. Only where
  the drop starts, not at each phrase inside it, and the next hit a beat later at the earliest.
- **Kick and bass leave for a drop's last bar: the rise is that whole bar** (the DJ, 2026-12-28;
  158998567 bar 49). Where the bass plays on it stays the last 2 beats.
- Hits on the music's accents, never a look carrying the whole drop alone, looks changing
  with the drop's own patterns.
- No vocal glow over a drop unless the voice leads it.
- Drop runs that sound alike get the same looks; a different-sounding run gets others.
- A drop repeats its unit; the last 32 beats of a long one bring in something gently rising.
- After 8 bars on one look a long drop takes its second look, then comes back, as in the DJ's own
  236069467. *Awaiting the DJ's verdict* (on 2026-12-21 they called a switch to a completely different
  look halfway bad). Sung drops keep theirs longer, 24-31 bars are fine (the DJ, 2026-12-28).

### Breakdowns
**Where drums and bass both play, flash on the beat like a heartbeat** (Fest Heartbeat,
period 1, nothing on top). Drums alone are not enough. At least 2 bars: a single heartbeat
bar looks randomly placed.

### Fills
- **In a drop's down bar, never hard black** (the DJ's bar-32 edit): full on the playing
  beats, a fade 255 to 0 over each run of silent beats. A quick sparkle-like look in the
  colors of the drop look before it, never a solid flash.
- Outside a drop, where the beat stops: flash on the playing beats; on the others a dim light that
  follows the synth, black only in real silence (the DJ, 2026-12-28; 208483693 bar 8).
- No silence: a calm rise over the fill's last 2 beats, no strobe.

### Vocals
- A soft glow on its own layer, **only where the voice really sings** (a glow over the
  whole line was "too much"). Its brightness follows the vocal stem: **up exactly when the
  voice comes in, never before** (judged per beat it was a beat early), dark in the
  breaths. Syllables ripple it, they do not blink.
- A pad or riser in the vocal stem is no singer: a line whose loudest bar stays under 0.7 gets
  no glow (249627288 bars 15-20, "not needed here").
- Span the whole phrase when the line is only a bar short of either edge; skip lines
  shorter than 2 bars.

### Outro
Fades down over the whole outro to the song's end: no dead last bar, no closing strobe.

## Open questions for the DJ
- Fest Heartbeat, the flash into each drop and the white hits
  are the same in every song: a signature to keep, or should they vary too?
- Verdicts on the four sections marked *awaiting*.

## Technical gotchas
- A region with `periodFit` must also have `period` (`period = beats / periodFit`), or it
  renders black.
- Linked copies (`parentId`) of another length get the parent's curves cut or held at the end,
  not stretched: a curve that must reach its end, or follow its own music, cannot be linked.
- Write with `db.cjs write <show.json>`: it replaces the song's regions and palette, is safe
  while LEDroom runs, and refuses a show that breaks the editor's region rules (no overlap
  on a layer, layers 0-2): fix the generator, not the check.
