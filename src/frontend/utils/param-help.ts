import { LOOKS } from "@backend/nest/features/led/fest-looks-table";

/**
 * What each effect parameter does, for the info tooltips next to its name. The
 * texts follow the effects' own descriptions in the firmware
 * (firmware/WLED/usermods/festival_fx/festival_fx.cpp). A slider or switch is looked
 * up by the effect's label for it, an effect's own meaning first (the same label
 * can mean different things in two effects), then the label's general meaning.
 */

/** The parameters the app adds to every effect, by key. */
const APP_HELP: Record<string, string> = {
  period:
    "How many beats one cycle of the effect lasts: every flash, sweep or step takes one cycle. Shorter is faster. A curve speeds the effect up or slows it down over the region.",
  dir: "Which way the effect runs and how fast, as a share of its full speed: above 0 forward, below 0 from the other end of the strip, 0 stands still.",
  bri: "How bright the region is, from 0 (dark) to 100 %. Draw a curve for fades and swells.",
  sx: "The effect's speed when it is not on the beat clock.",
  ix: "The effect's first setting.",
  c1: "The effect's second setting.",
  c2: "The effect's third setting.",
  c3: "The effect's fourth setting.",
  col0: "The effect's first color slot.",
  col1: "The effect's second color slot.",
  col2: "The effect's third color slot."
};

/** A label's meaning in most effects that use it. */
const LABEL_HELP: Record<string, string> = {
  "rate (no clock)": "Speed of the effect when it is not on the beat clock.",
  "# of dots": "How many dots sweep at once (1 to 4).",
  acceleration: "How much faster it gets toward the end of the cycle (2× up to 256×).",
  amount: "How deep the bright patches dim.",
  balls: "How many balls bounce (1 to 3); the extra balls land 2 and 4 times per cycle, lower.",
  bars: "How many bars are on the strip (2 to 12, in pairs of colors).",
  "base level": "Brightness of the color under the hits or sparkles, between beats.",
  "beat level": "How strong the hits are that are not the accent.",
  blocks: "How many color blocks the strip is split into (2 to 16).",
  bounce: "Runs there and back (ping-pong) instead of starting over at one end.",
  breathe: "How deep the slow breath dims the light every cycle.",
  burst: "How big the burst is where the beam lands.",
  "color shift": "How far the color leans toward color 3 as it dims.",
  colors: "How many evenly spaced palette colors are used (2 to 16).",
  contrast: "How dark the gaps between the bright parts get.",
  copies: "How many copies run at once (spread over the cycle or over the strip).",
  crossfade: "How much of the cycle the blend from the previous color takes (0 = instant jump).",
  curtains: "How many curtains of light there are.",
  curve:
    "The ramp's shape: low starts slow and shoots up at the end, middle is even, high starts fast.",
  "dark part": "How much of the cycle is black before the light comes back.",
  decay: "How fast the light fades after each hit: low is a long glow, high a short punch.",
  density: "How many pixels light up.",
  depth: "How deep the breath dims the light.",
  dots: "How many dots swing along the strip (1 to 4), each faster than the one before.",
  down: "The ramp falls over the cycle instead of rising.",
  drain: "The strip empties over the cycle instead of filling.",
  drift: "How far the colors move every cycle (0 = they stay still).",
  dual: "Adds a mirrored second head from the other end.",
  duty: "How much of each cycle the light is on.",
  "duty cycle": "How much of each cycle the light is on.",
  "ease in": "Starts slow and speeds up into the landing at the end of the cycle.",
  every:
    "Every how many cycles the full accent hit comes (at a 1 beat cycle: the bar's first beat).",
  fade: "How soft the light's edge fades out.",
  "fade length": "How long one twinkle lasts.",
  flare: "How much the beat lifts the flames.",
  "flash length": "How long the hit stays before it settles.",
  flashes: "How many flashes per cycle: one on the beat, the rest at random moments (1 to 3).",
  "flashes per level": "How many flashes before the strip splits into twice as many zones.",
  flicker: "How much the light flickers, like a candle.",
  floor: "The lowest level the light falls to between hits.",
  "from center": "Starts in the middle of the strip and runs out to both ends.",
  "from end": "Starts at the end of the strip instead of the middle.",
  "from top": "Hangs down from the end of the strip instead of rising from the start.",
  gap: "How much of each chop is black.",
  "gap size": "Every how many pixels one is lit (2 to 17).",
  "group size": "How many pixels form one group (1 to 16).",
  height: "How high the flames reach.",
  highlight: "How white the meeting points of the waves get.",
  hit: "How strong the hit is when the light comes back.",
  "hold level": "Brightness between the hits.",
  "hue step": "How far along the palette the next flash's color is.",
  inward: "Runs from the ends to the middle instead of outward.",
  layers: "How many wave layers roll over each other (1 to 3).",
  level: "How far the strip is filled, like a level meter. Draw a curve from a stem.",
  "lit zones": "How many zones flash at once (1 to 4).",
  "max zones": "Up to how many zones the strip splits into (1, 2, 4 … 32).",
  memory: "How many earlier notes stay visible as they fade.",
  mirror: "Symmetric around the middle of the strip.",
  motion: "How much of the cycle the movement takes; it holds still for the rest.",
  open: "The shutter opens over the cycle instead of closing.",
  overlay: "Black background, so it blends over the layers below.",
  particles: "How many particles float (1 to 32).",
  "pattern 1-8": "Which of steps 1 to 8 are on (a bit pattern, like a trance gate).",
  "pattern 9-16": "Which of steps 9 to 16 are on (a bit pattern, like a trance gate).",
  position: "Where along the strip the light sits (the middle by default).",
  pulse: "How much the light dims between beats.",
  reach: "How far a ring spreads.",
  repeats: "0 is one plain gradient; more repeats the colors along the strip.",
  reverse: "Runs the other way along the strip.",
  saturation: "How rich the colors are; below half mixes in white.",
  scale: "Size of the patches: more is smaller.",
  second: "How strong the second, softer pulse is.",
  shake: "How much the filling edge shakes toward the end of the cycle.",
  sharpness: "How narrow the waves are.",
  shift: "How far the color turns around the color wheel every cycle (0 = still).",
  shimmer: "How much the curtains ripple.",
  shuffle: "The parts light up in a random order in every phrase.",
  size: "How big the head, dot or glow is.",
  slats: "How many blinds the strip is split into (1 = one shutter over the whole strip).",
  smooth: "Crossfades from the previous colors over the cycle instead of jumping.",
  softness: "How soft and blurred the edges are.",
  sparkle: "How unevenly the tail decays, like sparks.",
  "sparkle length": "How long each sparkle lasts, as part of the cycle.",
  sparkles: "How many pixels sparkle behind the band.",
  split: "The second half of the strip flashes the opposite color.",
  "split (color/half/odd)":
    "What alternates: low = the whole strip between colors A and B, middle = left and right half, high = odd and even pixels.",
  spread: "How far the color changes from one end of the strip to the other.",
  "start rate": "How many per cycle at the start (1 to 16).",
  steps: "How many steps the pattern has (1 to 16).",
  stripes: "How many stripes are on the strip (2 to 33).",
  tail: "How long the fading tail behind it is.",
  "to center": "The beam runs from both ends to the middle.",
  trail: "How long the fading trail behind it lasts.",
  travel: "How much of the cycle the beam takes to arrive; the burst takes the rest.",
  "two colors": "The resting parts show color B instead of the background.",
  "wave width": "How many waves fit on the strip (1 to 8).",
  waves: "How many waves fit on the strip.",
  whiteness: "How white the hit gets.",
  width: "How wide the lit band, beam or ring is.",
  "zone size": "How much of the strip one flash lights.",
  zones: "How many zones the strip is split into."
};

/** What a color slot is for, by the effect's name for it. */
const COLOR_HELP: Record<string, string> = {
  fx: "The effect's main color.",
  "fx 2": "The effect's second color.",
  a: "The first of the two alternating colors.",
  b: "The second color.",
  bg: "The background: what shows between the lit parts (black is off).",
  flash: "The color of the flash.",
  hold: "The color held between the hits.",
  accent: "The color of the full accent hit.",
  burst: "The color of the burst.",
  sparkle: "The color of the sparkles.",
  "far end": "The color at the far end of the strip.",
  l: "The color of the left half.",
  r: "The color of the right half.",
  cs: "The effect's third color."
};

/** Where an effect's own meaning of a label differs from the general one. */
const EFFECT_HELP: Record<string, Record<string, string>> = {
  Strobe: { decay: "How long the flash fades out after its on time (0 = hard cut)." },
  "Step Chase": {
    width: "How much of each zone is lit.",
    tail: "How many zones fade out behind the active one (0 to 7)."
  },
  Gate: {
    duty: 'How much of an "on" step is lit.',
    decay: "How the light fades after each step."
  },
  "Center Burst": { fade: "How soft the ring's leading edge is." },
  "Fill Up": { softness: "How blurred the filling edge is." },
  Glitter: {
    density: "How many pixels flash every cycle.",
    decay: "How steeply the flashes fade."
  },
  Scanner: { size: "How long the head is." },
  Shutter: { softness: "How blurred the shutter's edges are." },
  "Pulse Wave": {
    width: "How wide the band is.",
    decay: "How fast the band dims as it travels.",
    trail: "How long the fading tail behind the band is."
  },
  "Random Zones": { decay: "How the zone fades over the cycle (0 = holds)." },
  Ramp: { floor: "The level the ramp starts from." },
  Laser: { width: "How wide the beams are.", tail: "How long the beams' tails are." },
  Comet: { size: "How big the comet's head is.", tail: "How long its tail is." },
  "Rainbow Strobe": { decay: "How long the flash fades out after its on time (0 = hard cut)." },
  Twinkle: { density: "How many pixels twinkle every cycle." },
  Ripple: { width: "How wide the ring is." },
  "Stack Strobe": { duty: "How long each flash is on." },
  "Odd Even": { decay: "How much the lit groups dim over the cycle." },
  Bounce: { balls: LABEL_HELP.balls },
  Sinelon: { trail: "How much of the dot's way in the last part of a cycle its trail covers." },
  Phaser: { sharpness: "How narrow the waves are." },
  Waves: { depth: "How dark the troughs between the waves get." },
  Noise: { scale: "Size of the clouds: more is smaller." },
  Heartbeat: { decay: "How fast the pulses fade." },
  Meter: { pulse: "A kick of extra height on every beat." },
  Rainbow: { size: "How many rainbows fit on the strip (0.5 to 8)." },
  "Chase Sparkle": {
    width: "How wide the running band is.",
    trail: "How far behind the band the sparkles last."
  },
  "Beam Burst": { width: "How wide the beam is." },
  "Note Dots": { size: "How big each dot is.", memory: "How many notes stay visible (1 to 8)." },
  "Note Build": {
    steps: "How many parts the strip is cut into; each note lights the next one.",
    fade: "How much the older parts dim.",
    width: "How much of each part is lit."
  },
  "Note Ripples": {
    width: "How wide the rings are.",
    memory: "How many rings spread at once (1 to 4)."
  },
  "Riser Strobe": {
    "start rate": "How many flashes per cycle at the start (1 to 16).",
    duty: "How much of each flash is lit."
  },
  Collide: {
    width: "How wide the beams are.",
    burst: "How much of the cycle the burst in the middle takes."
  },
  "Shake Fill": { flicker: "How much the light flickers toward the drop." },
  Drift: { size: "How big each particle's glow is." },
  Glow: { flicker: "How much the light flickers, like a candle." },
  "Hit Hold": { fade: "How slowly the hit fades into the hold level (0 = hard cut)." },
  Accent: { decay: "How fast each hit fades: low is a long glow, high a short punch." },
  "Sparkle Base": { density: "How many pixels sparkle." },
  Shimmer: { scale: "How many patches: more is smaller." },
  "Gradient Flip": {
    sharpness: "From a soft gradient (low) to a hard split (high).",
    crossfade: "How long the swap takes (part of the cycle, 0 = instant)."
  },
  Spotlight: { width: "How big the pool of light is.", softness: "How far its edges fade." },
  Ends: { width: "How far in from the ends the light reaches.", softness: "How soft its fade is." },
  Stripes: {
    duty: "How much of each stripe is lit.",
    softness: "How soft the stripes' edges are."
  },
  "White Hit": { decay: "How fast the hit fades: low is long, high is short." },
  Negative: { crossfade: "How long the turn to the negative takes (part of the cycle, 0 = cut)." },
  Stutter: { "start rate": "How many chops per cycle at the start (1 to 16)." },
  Crash: {
    width: "How wide the beams and the burst are.",
    burst: "How bright the burst is and how long it lasts.",
    wander: "How far from the middle the beams may meet; the place changes every cycle."
  },
  Cradle: {
    size: "How big the balls are.",
    swing: "How far the outer balls swing out.",
    row: "How bright the resting balls between them are."
  },
  Echo: {
    size: "How big the hit and its echoes are.",
    spread: "How far apart the echoes land.",
    length: "How long the hit and its echoes glow."
  },
  Firework: {
    size: "How big the rocket and the embers are.",
    spread: "How far the embers fly.",
    linger: "How long the embers glow."
  },
  Rope: {
    twists: "How often the two cords cross along the strip.",
    threads: "How clearly the threads inside the cords show.",
    kick: "How much the light dims between beats."
  },
  Tide: {
    height: "How far up the strip the highest wave comes.",
    foam: "How much foam the wave leaves behind.",
    variety: "How different in height the waves are."
  },
  Curtains: {
    folds: "How many folds the curtains have.",
    depth: "How dark it gets between them.",
    "fine folds": "How strongly the small folds show."
  },
  Magnet: {
    pull: "How far the dots are pulled together: at the end the whole strip is lit. Draw a rising curve for a build.",
    dots: "How many dots there are (6 to 16).",
    tremble: "How much the dots tremble before they are pulled in."
  },
  Supernova: {
    size: "How big the beams and the embers are.",
    spread: "How far the embers fly.",
    wander: "How far from the middle the beams may meet; the place changes every cycle."
  },
  Flood: {
    height: "How far up the strip the highest wave comes.",
    twists: "How often the cords in the water cross.",
    variety: "How different in height the waves are."
  },
  Storm: {
    size: "How big the hits and their echoes are.",
    folds: "How many folds the curtains behind have.",
    background: "How bright the curtains are between the hits."
  },
  Shockwave: {
    twists: "How often the two cords cross along the strip.",
    push: "How far the shock bends the cords.",
    width: "How wide the shock is."
  },
  Kaleido: {
    folds: "How many folds each piece has.",
    mirrors: "How many mirror images there are to each side (1 to 4).",
    "fine folds": "How strongly the small folds show."
  },
  "Big Bang": {
    size: "How big the embers of the burst are.",
    dots: "How many dots gather (6 to 16).",
    "second color": "How much color B the burst has."
  },
  Vortex: {
    twists: "How many twists there are.",
    pull: "How much tighter the twists get toward the middle.",
    kick: "How much the light dims between beats."
  }
};

/** Tri Wipe's numbered colors wipe over each other in turn. */
const TRI_WIPE_HELP =
  "One of the three colors that wipe over each other in turn, a third of the cycle each.";

/** The look effects' sliders (one engine, see fest_looks.h). */
const LOOK_HELP: Record<string, string> = {
  size: "How big the shape is.",
  tail: "How long its tail is, or how soft its edges are.",
  amount: "How sharp the waves, how dense the sparks or how contrasted the clouds are.",
  copies: "How many copies run at once, spread over the cycle or over the strip."
};

/**
 * Help for one of an effect's parameters: `param` its key (a lane or option key),
 * `label` the name the effect gives it, `effect` the effect's full name.
 */
export function paramHelp(param: string, label: string, effect?: string): string | undefined {
  const key = label.trim().toLowerCase();
  if (param === "period" || param === "dir" || param === "bri") return APP_HELP[param];
  if (param.startsWith("col"))
    return (effect === "Beat Tri Wipe" && TRI_WIPE_HELP) || COLOR_HELP[key] || APP_HELP[param];
  if (effect && effect in LOOKS && LOOK_HELP[key]) return LOOK_HELP[key];
  const short = effect?.replace(/^(Fest|Beat) /, "");
  return (short && EFFECT_HELP[short]?.[key]) ?? LABEL_HELP[key] ?? APP_HELP[param];
}

/**
 * Plainer names for the firmware's labels where they are jargon. The firmware
 * keeps its names (firmware-parity.test.ts); only the app shows these.
 */
const FRIENDLY_LABELS: Record<string, string> = {
  "rate (no clock)": "Speed",
  duty: "On time",
  "duty cycle": "On time",
  decay: "Fade out",
  floor: "Lowest level",
  "pattern 1-8": "Steps 1–8 on",
  "pattern 9-16": "Steps 9–16 on",
  "split (color/half/odd)": "Alternate",
  "hue step": "Color step",
  "# of dots": "Dots",
  "gap size": "Spacing",
  "ease in": "Speed up",
  every: "Accent every",
  memory: "Notes shown",
  travel: "Travel time",
  motion: "Move time",
  "flashes per level": "Flashes per split",
  "start rate": "Start count",
  amount: "Strength"
};

/** Plainer names for color slots (the rest read "<name> color"). */
const FRIENDLY_COLORS: Record<string, string> = {
  fx: "Color",
  "fx 2": "Color 2",
  bg: "Background",
  a: "Color A",
  b: "Color B",
  l: "Left color",
  r: "Right color",
  cs: "Color 3"
};

/** The name the app shows for an effect's label (the label itself when it is plain already). */
export function paramLabel(label: string): string {
  return FRIENDLY_LABELS[label.trim().toLowerCase()] ?? label;
}

/** The name the app shows for an effect's color slot. */
export function colorLabel(label: string): string {
  const name = label.trim();
  if (/^\d+$/.test(name)) return `Color ${name}`;
  return FRIENDLY_COLORS[name.toLowerCase()] ?? `${name} color`;
}
