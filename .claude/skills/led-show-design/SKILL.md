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
- **Wow factor: movement**, especially light that follows the melody and grows with builds. Never by its
  direction: no direction curve from the melody or a stem (the DJ, 2026-12-29); a fixed reverse is fine.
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
  region note. The DJ can also have just those parts changed ("Change them", `--marked`), or ask for
  another show that keeps what they changed or picked ("Another show" in Versions, `--again`).
- There is no trained model yet. The show log (`showExamples`) is training data for a
  future own model; never suggest bringing back LLM generation.

## Two steps: the arrangement, then the effects
**First where regions start and end, checked; only then what they look like** (the DJ, 2026-12-28, on
142671348 bar 47: the glow ended with the voice, the look under it ran on two bars). In breaks and
grooves every layer keeps to the same edges, on phrase ends and where a voice or an instrument comes in or goes out,
2 to 16 bars each, and effects add no edges. An automatic check decides; the DJ sees only the
doubtful songs (LEDroom's playlist picker, "Check the arrangement"). Builds and drops still cut their
own looks: to follow once the DJ has judged this.

**Few effects at once: "less can be more to the eye"** (the DJ, 2026-12-28). One base look a part and at most one
look on top: the voice in breaks and builds, nothing in grooves and intros, in a drop only what it adds to an
earlier one like it. No glitter, no hats. This goes before every rule below that adds a layer.

**Parts that sound alike look alike, anywhere in the song** (the DJ, 2026-12-29): the outro takes the intro's
look when they sound the same. Almost the same: the same look, and what the later part adds on top (the voice's
glow; for the drums, bass or synth a soft second look, never white hits). Found behind the scenes (`twins()`), never shown as letters or names.
The limits (`AKIN`: drops 0.82, builds 0.77, breaks 0.85, the rest 0.8) are what parts of different songs hardly
reach by chance; *they await the DJ's verdict.*

**How the DJ cuts** (their own edit of the plain-color arrangement of 39226353, 2026-12-28; `run.mjs <songId>
--arrangement --write` puts such a view into LEDroom, one line, a color a part):
- A **fill**, the last 2 to 4 beats of a phrase where the kick stops, is a part of its own (the last 2 only where the bass plays on).
- Drop phrases that sound alike with no fill between them are one part, 16 bars at most.
- A 12 bar or longer build is cut where rekordbox's last phrase in it starts. *From one song: awaiting more.*
- A **pre-drop** is a part of its own: the bar before a drop that comes a bar late, or a build's last 1-2 bars without drums.

## Reading the song
rekordbox's phrases and labels are a starting point, not the truth: correct them with the
stems (drums, bass, vocals, other).
- **A drop needs kick and bass together** (drums stem > 0.88, bass > 0.85 over a bar). Do
  not soften it: at 0.82 the build the DJ corrected in 236069467 (bars 9-16) reads as a drop.
  A "Chorus" without them is still the build; one that gets them later starts its drop there.
  Where a drop starts, its first 4 bars together may meet the limits instead of its first bar
  alone (*awaiting the DJ's verdict*).
- **Only a song left with no drop at all** is measured against its own fullest Chorus instead: limits a
  little under that Chorus, with drums at 0.7, bass at 0.5 and a kick as the floor (2026-12-28, 56 of the
  89 songs without a drop got one). *Awaiting the DJ's verdict.*
- **A drop starts at the bar the kick comes in** when the music changes there and the bass is only a
  little under the limit: one bar earlier at most, never more (236069467). *Awaiting the DJ's verdict.*
- **A Chorus where kick, drums and bass all come in at once is a drop from there**, with a bass a little
  under the limit too (over 0.6); never where the bass played before (83039025 bars 33 and 97).
  *Awaiting the DJ's verdict.*
- **A half-time drop is a drop** (dubstep, trap): kick about once a bar for 4 bars, drums and bass at
  the same limits, no voice leading (the DJ, 2026-12-27). In rekordbox's Chorus also under a voice and
  with a bass that rests between its notes (over 0.6): 39226353 bars 73-89. **The light moves with the
  slow beat** (the DJ, 2026-12-28): looks and heartbeat at half speed.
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
- **Effects from the whole catalog** (about 250), in any kind of part, picked by
  how few songs (the last generated ones first) use them. Variants of one effect (In, Out,
  Fade, Mix, Duo, Spread, Hue...) count as the same effect. The DJ wants more complex ones (2026-12-29):
  story effects that tell something over several beats, and combinations of them (`fest-stories.ts`).
- **An effect may come back, its look may not**: every song plays it with slider settings of its own, and
  what the DJ picked in Versions comes more often (2026-12-29). *Awaiting the DJ's verdict.*
- **Structure from the song's own patterns, no template** (the DJ, 2026-12-23: "don't keep
  the structure, re-invent based on the patterns in the music"). Looks change where the
  music's pattern changes (its motif, 2-4 bar units, a call and its answer); accents land
  on the riff of what leads (lead, bass or voice); a build
  grows with what really rises in it. *Awaiting the DJ's verdict.*
- **Parts that sound alike share looks.** Compare stem and band levels, not labels.
- **The song's patterns on more than brightness** (the DJ, 2026-12-27): a look's size follows
  the voice, the lead's or the bass's notes, or a bar shows as many shapes as the riff has notes in it.
  *Awaiting the DJ's verdict.*
- **Never one look for a long stretch** (a 28-bar groove on one look was "too lazy"); a long
  intro is the exception, and neighbors on the very same look are one region. After 32 bars
  a break or groove takes another look, then comes back (193442525 stood 73 bars of break on one).
  *Awaiting the DJ's verdict.*

## Feel
- **No strobe looks.** The DJ finds them disturbing: no Strobe, Flash, Gate, Stutter,
  Blink or Theater looks, no rainbow looks.
  Measured too, not only by name: a beat look may go on and off 1.5 times a beat at most.
- **No strobe into a drop either** (the DJ, 2026-12-28: always Comet and a strobe before the drop, "find
  new alternatives"). Every drop, also one straight out of the intro, gets a lead-in instead (see Builds).
- **Calm, not hectic**, except where the music asks for punch (drops, the heartbeat).
- **Light on the beat, not between** (39226353: "I need to show red light on the beat").
  A look that pulses must peak on the beat; a Swell peaks halfway and is out. Others that peak
  between the beats start at their peak, so they land on it (a third more effects for drops and
  grooves; *awaiting the DJ's verdict*). Not a look that lights up at once at its cycle's start, like
  Pulse Wave: that is its hit, and shifted it came before every beat and again just before the region's
  end (162075258, the DJ 2026-12-29). The DJ
  prefers a new effect over an app-side switch when no existing look does the job.
- **Any effect may play in any kind of part** (the DJ, 2026-12-29, who took back the limits on what plays where):
  no effect is kept for breaks or out of them, and quiet parts may pulse and burst. Still out everywhere:
  strobes, looks that peak between the beats, looks that stand still. Builds, fills and the heartbeat keep
  their short lists, as those looks must climb or hit.
- **Quiet parts follow the music in brightness:** how loud the music bed plays (a dim steady light, not black,
  where only drums, bass or a voice play). *Awaiting the DJ's verdict.*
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
- **Two colors per song**, saved as its palette, **a pair no other song has** (the DJ, 2026-12-29). The family from the song's energy against
  the library: calm blues, mid magentas, high reds. The DJ called the energy-moved colors
  "great" (2026-12-21); the family now comes from library energy, as rekordbox's mood put
  76 of 80 songs in one family. *The energy family awaits the DJ's verdict.*
- **No seasonal themes:** a playlist named after Christmas is a party set, no red-green.

## Section by section

### Intro
**One look alone over the whole intro, in one region, rising from half its light** (the DJ on
249627288, 2026-12-28: out of the dark was "too pale", and cut into 2-bar regions they looked
for what had changed). No accents, hats or vocal glow on top;
up to the lead-in where a drop follows. A long intro that stays the same
is fine, do not cut it up.
**An opening of the song's own:** the look the fewest other songs open with; one that comes
round again runs the other way or in swapped colors.

### Grooves
Follow what plays, each sound its own base look: kick alone a restrained beat pulse, bass
in a beat-locked pattern with motion, synth-led something slow and flowing. The DJ's own
kick pulse tuning on a Bars/Dots Pulse look (236069467): period 2 beats, Tail 255, Amount
255, Copies 31, on bars Size 120 narrowing to 105, brightness 150 rising to 210.
No shimmer on the hats (see "Few effects at once").

### Builds
- **Must clearly feel like a buildup**: something growing from empty to full by the drop (Stripes
  get thicker, from nearly dark to full, whatever the riser does: the DJ, 2026-12-28), getting
  brighter, its color moving to the drop's. No glitter on top (see "Few effects at once").
  Sixteen effects do that with one slider (`openings.json`, measured), where it was five and nearly half
  the songs had Spotlight. *Awaiting the DJ's verdict.*
- **One region for the whole build**; only silent fills and the last fill cut it. A build is
  the climb, 16 bars at most: a longer "Up" is a verse first, shown by what plays (102289054
  had 29 bars of one build look over voice, groove and roll). *Awaiting the DJ's verdict.*
- **A steady period, no artificial speed-ups** (the DJ flattened them all on 236069467).
  The light only speeds up where the music does.
- **The pre-drop fill**: one look growing from dark to full, held in the accent color, then up to
  white; another effect for each drop.

### Drops
- **A look moves at the beat's speed, and two effects may play at once** (the DJ, 2026-12-28, on
  153295592's versions): one move per beat (two in a half-time drop), the second effect on a layer of
  its own. Use the whole catalog bravely, not the same few looks.
- **No white hits ("Hit: Solid") on top of a drop, nor on a build's drum roll** (the DJ, 2026-12-28, on
  153295592: "strobe like thing not needed"). The looks themselves carry the beat.
- **Kick and bass leave for a drop's last bar: the rise is that whole bar** (the DJ, 2026-12-28;
  158998567 bar 49). Where the bass plays on it stays the last 2 beats.
- Never one look carrying the whole drop alone: looks change with the drop's own patterns.
- No vocal glow over a drop unless the voice leads it.
- Drop runs that sound alike get the same looks; a different-sounding run gets others.
- A drop repeats its unit; the last 32 beats of a long one bring in something gently rising.
- **Alike bars inside a part make a pattern** (the DJ's own edit of 153295592, 2026-12-29, "almost perfection"):
  find where the lead's riff comes back, and put another look there each time, on top of the base look that runs on.
  Drop at bar 25: Kaleido runs on; on beats 3-4 of every second bar, where the riff's answer ends, Flood plays a
  beat forward and a beat in reverse. Where only the answer repeats (bars 31-32) Flood comes every beat, and the last
  beat stays free. Flood is also the look of the break (bars 49-56) that plays this riff alone, a bar each way.
  The drop at bar 73 takes the pattern over with another ending. *Read from one song: awaiting the DJ's yes.*
- **After 32 beats a drop changes, but not to another effect** (the DJ, 2026-12-29): the same look with
  other curve values, the other way or in other colors. (On 2026-12-21 they called a switch to a completely
  different look halfway bad.) A second effect only after 16 bars, *awaiting the DJ's verdict*; sung drops
  may keep theirs longer, 24-31 bars are fine (the DJ, 2026-12-28).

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
- No silence: a calm rise over the fill's last 2 beats, no strobe; never of one beat (the DJ's edit of 104536927).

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
Fades down over the whole outro to the song's end: no dead last bar, no closing strobe. Where the beat
stops before the song does, the last fade starts there and ends with the last sound.
A song that is over before its beat grid is: the light goes out with the last sound, over a bar at most, and stays
dark in the silence. *Awaiting the DJ's verdict.*

## Open questions for the DJ
- Fest Heartbeat is the same in every song: a signature to keep, or should it vary too?
- Verdicts on every rule marked *awaiting*.

## Technical gotchas
- A region with `periodFit` must also have `period` (`period = beats / periodFit`), or it
  renders black.
- Linked copies (`parentId`) of another length get the parent's curves cut or held at the end,
  not stretched: a curve that must reach its end, or follow its own music, cannot be linked.
- A region that plays the very same look, curves and length as an earlier one is a linked copy
  of it (the DJ, 2026-12-29), so one edit changes them all. `link_alike` in `make_show.py` does it.
- Write with `node tools/show-gen/run.mjs <songId> --write` (`db.ts` does the writing): it replaces the song's regions and palette, is safe
  while LEDroom runs, and refuses a show that breaks the editor's region rules (no overlap
  on a layer, layers 0-2): fix the generator, not the check.
