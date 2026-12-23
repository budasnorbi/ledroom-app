# Research notes for LED show design (not the DJ's rules)

From a web research pass on 2026-12-21. Defaults only where the DJ's rules in SKILL.md say
nothing; the DJ's rules always win. Ask before making one a rule.

## Color from the music's energy and mood
- Energy (arousal) is the strongest link from music to color: more energetic, louder,
  punchier music goes with more saturated, darker, redder colors (r about .72 saturation,
  .76 redness, -.55 lightness; Whiteford et al. 2018, 34 excerpts). Stage-lighting
  technicians pick more red as arousal rises and more blue as it falls. Dubstep and heavy
  music skew dark red; trance and progressive house are more saturated and less dark.
- Happy music (valence) goes with lighter, yellower colors (r about .48 / .47).
- Do not map key or major/minor to warm/cool: no study supports it. If key is used, only to
  keep a set's colors in one hue family.
- Tempo is a weak modifier at most; never pick hue from tempo alone.
- Palettes of 3-5 colors with a minimum hue gap work better than one main color
  (Music2Palette, 2025).

## Pacing over the whole song
- Save the biggest looks for the climaxes; the first drop should not use everything, so the
  last drop can still go higher. Build intensity in waves, wind down between.
- Flashing frantically on every beat and riff is "nauseating" (festival LDs); one well-timed
  change beats constant motion.
- Never go fully dark for long; keep some light.
- Producers often cut everything for a half or full bar before the drop; a pull-back there
  (dim, not black) makes the drop hit harder. Follow the silent beats in the stems.
- Lighting actions on downbeats read as strongly in time (AuraLuxMuse raters).
- Keep the number of changes per window matched to the music's pace (AuraLuxMuse's
  "event density").
- Chase and effect speeds as beat multiples (period in beats), never fixed milliseconds.

## Toward an own model (show log)
- Skip-BART (ICLR 2026) learns one hue + brightness per 0.1 s frame from audio (OpenL3
  embeddings), saturation fixed at 255. Labels came from concert video: per frame the mode of
  the hue histogram and the weighted mean brightness, dark pixels ignored. 699 clips from 35
  shows; still needed pretraining. Rated 4.35/7 vs. 4.51 for real shows and 2.67 for an
  emotion-to-color rule system. No license stated for code or data.
- So a handful of hand-made shows cannot train a model. Data can come from videos of DJ sets
  with the same labelling trick; the effect choice (which WLED look) needs its own labels from
  the show log, since video only gives color and brightness.
- AuraLuxMuse (SIGGRAPH Asia 2026) retrieves and adapts expert cue sequences rather than
  generating from scratch: a fit for "reuse approved looks, adapt to the song".
