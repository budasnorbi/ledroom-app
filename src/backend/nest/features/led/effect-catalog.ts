import z from "zod";
import { C3_MAX } from "./effect-defaults";
import {
  parseEffectControls,
  parseEffectDefaults,
  SLIDER_KEYS,
  type EffectControls
} from "./effect-controls";
import { LOOK_DATA, LOOKS, type LookName } from "./fest-looks-table";
import type { WledEffect } from "./led.types";
import type { Look } from "./look-recipe";

/**
 * The festival_fx effects (WLED repo: usermods/festival_fx) the app knows, one
 * typed entry per effect: its WLED metadata as in the firmware and what the app
 * needs beyond it (start period, direction, …). Every entry is checked by
 * EffectDefSchema when this module loads; firmware-parity.test.ts checks that
 * the firmware has the same effects with the same metadata.
 */

const OptionKeySchema = z.enum(["o1", "o2", "o3"]);
const SliderKeySchema = z.enum(["sx", "ix", "c1", "c2", "c3"]);

/**
 * What a direction below 0 does to an effect:
 * - "mirror": the effect keeps running forward and starts from the other end of
 *   the strip (from its next restart on, see regionClockAt()): effects that move
 *   one way, so a tail stays behind its head and a build keeps building.
 * - "reverse": the effect plays backwards in time (a shutter opens instead of
 *   closing, a flow turns around smoothly): effects a mirror can't change
 *   (symmetric, random or without a place on the strip) and flowing ones.
 */
export type DirectionMode = "mirror" | "reverse";

/**
 * An effect's direction rule: always one mode, or mirror unless an option makes
 * it symmetric (`reverseWith`: from the middle, two mirrored heads), or the
 * other way round (`mirrorWith`: Pulse Wave runs out from the middle unless
 * "From end" is on).
 */
const DirectionRuleSchema = z.union([
  z.enum(["mirror", "reverse"]),
  z.object({ reverseWith: OptionKeySchema }).strict(),
  z.object({ mirrorWith: OptionKeySchema }).strict()
]);

/** Beats per cycle. */
const BeatsSchema = z.number().positive().max(64);

/** An effect as written in the tables below. */
const EffectEntrySchema = z
  .object({
    name: z.string().regex(/^(Fest|Beat) \S/, "a festival_fx name starts with Fest or Beat"),
    /** WLED metadata after the name (`sliders;colors;palette;flags;defaults`), exactly as in the firmware. */
    data: z.string(),
    direction: DirectionRuleSchema,
    /** Period the effect gets when it is picked (default DEFAULT_CLOCK_PERIOD). */
    startPeriod: BeatsSchema.optional(),
    /** Period of the picker's preview, when the start period would be too slow to read. */
    previewPeriod: BeatsSchema.optional(),
    /** The effect starts over every `n` cycles, n set by this slider (Note Build: a phrase of Steps notes). */
    restartEvery: SliderKeySchema.optional(),
    /** How the effect takes the song's colors: its color slots, or its palette ("* Colors Only"). */
    songColors: z.enum(["slots", "palette"]).optional()
  })
  .strict();

type EffectEntry = z.input<typeof EffectEntrySchema>;

/** Default values in an entry's data, checked against its controls. */
const DefaultsSchema = z
  .object({
    sx: z.number().int().min(0).max(255),
    ix: z.number().int().min(0).max(255),
    c1: z.number().int().min(0).max(255),
    c2: z.number().int().min(0).max(255),
    c3: z.number().int().min(0).max(C3_MAX),
    o1: z.number().int().min(0).max(1),
    o2: z.number().int().min(0).max(1),
    o3: z.number().int().min(0).max(1),
    pal: z.number().int().min(0).max(255)
  })
  .partial()
  .strict();

const DEFAULT_CLOCK_PERIOD_BEATS = 1 / 4;

/** A checked effect: the entry with its kind, parsed controls and defaults. */
export const EffectDefSchema = EffectEntrySchema.transform((e) => ({
  ...e,
  kind: (e.name.startsWith("Beat ") ? "beat" : "fest") as "fest" | "beat" | "look",
  startPeriod: e.startPeriod ?? DEFAULT_CLOCK_PERIOD_BEATS,
  songColors: e.songColors ?? ("slots" as const),
  controls: parseEffectControls(e.data, 255),
  defaults: Object.fromEntries(parseEffectDefaults(e.data)) as z.input<typeof DefaultsSchema>
}))
  .pipe(
    z.object({
      name: z.string(),
      data: z.string(),
      kind: z.enum(["fest", "beat", "look"]),
      direction: DirectionRuleSchema,
      startPeriod: BeatsSchema,
      previewPeriod: BeatsSchema.optional(),
      restartEvery: SliderKeySchema.optional(),
      songColors: z.enum(["slots", "palette"]),
      controls: z.custom<EffectControls>(),
      defaults: DefaultsSchema
    })
  )
  .superRefine((def, ctx) => {
    const sliders = new Set<string>(def.controls.sliders.map((s) => s.key));
    const options = new Set<string>(def.controls.options.map((o) => o.key));
    for (const key of Object.keys(def.defaults)) {
      if (key === "pal") continue;
      const shown = (SLIDER_KEYS as string[]).includes(key) ? sliders : options;
      if (!shown.has(key))
        ctx.addIssue({ code: "custom", message: `${def.name}: default ${key} has no control` });
    }
    if (def.restartEvery && !sliders.has(def.restartEvery))
      ctx.addIssue({
        code: "custom",
        message: `${def.name}: restartEvery ${def.restartEvery} has no slider`
      });
    const option =
      typeof def.direction === "object"
        ? "reverseWith" in def.direction
          ? def.direction.reverseWith
          : def.direction.mirrorWith
        : undefined;
    if (option && !options.has(option))
      ctx.addIssue({
        code: "custom",
        message: `${def.name}: direction option ${option} has no checkbox`
      });
    if (def.songColors === "palette" && !def.controls.palette)
      ctx.addIssue({
        code: "custom",
        message: `${def.name}: takes song colors by palette but has none`
      });
  });

export type EffectDef = z.output<typeof EffectDefSchema>;

// AI: below section was generated by an AI
/** The hand-written festival_fx effects, in the firmware's order (data copied from festival_fx.cpp). */
const FEST_EFFECTS = [
  {
    name: "Fest Strobe",
    data: "Rate (no clock),Duty,Decay,,,Palette;Flash,Bg;!;1;sx=200,ix=40,c1=0",
    direction: "reverse"
  },
  {
    name: "Fest Step Chase",
    data: "Rate (no clock),Width,Zones,Tail,,Palette,Bounce;Fx,Bg;!;1;sx=200,ix=255,c1=48,c2=0",
    direction: "mirror"
  },
  {
    name: "Fest Bump",
    data: "Rate (no clock),Decay,Floor,,,Palette;Fx,Bg;!;1;sx=200,ix=64,c1=0",
    direction: "reverse"
  },
  {
    name: "Fest Gate",
    data: "Rate (no clock),Duty,Pattern 1-8,Pattern 9-16,Steps,Palette;Fx,Bg;!;1;sx=200,ix=160,c1=109,c2=109,c3=16",
    direction: "reverse"
  },
  {
    name: "Fest Alt Strobe",
    data: "Rate (no clock),Duty,Split (color/half/odd),,;A,Bg,B;;1;sx=200,ix=128,c1=128",
    direction: "reverse"
  },
  {
    name: "Fest Center Burst",
    data: "Rate (no clock),Width,Fade,,,Palette,Inward;Fx,Bg;!;1;sx=200,ix=40,c1=64",
    direction: "reverse"
  },
  {
    name: "Fest Fill Up",
    data: "Rate (no clock),Softness,,,,Palette,From center,Drain;Fx,Bg;!;1;sx=60,ix=16",
    direction: { reverseWith: "o2" },
    previewPeriod: 4
  },
  {
    name: "Fest Glitter",
    data: "Rate (no clock),Density,Decay,,,Palette;Fx,Bg;!;1;sx=200,ix=40,c1=96",
    direction: "reverse"
  },
  {
    name: "Fest Color Step",
    data: "Rate (no clock),Colors,Crossfade;;!;1;sx=200,ix=72,c1=0,pal=11",
    direction: "reverse",
    songColors: "palette"
  },
  {
    name: "Fest Scanner",
    data: "Rate (no clock),Size,Tail,,,Palette,Dual;Fx,Bg;!;1;sx=200,ix=32,c1=64",
    direction: { reverseWith: "o2" }
  },
  {
    name: "Fest Shutter",
    data: "Rate (no clock),Motion,Softness,Slats,,Palette,Open;Fx,Bg;!;1;sx=200,ix=160,c1=16,c2=0",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Pulse Wave",
    data: "Rate (no clock),Width,Decay,Trail,,Palette,From end;Fx,Bg;!;1;sx=200,ix=24,c1=32,c2=64",
    direction: { mirrorWith: "o2" },
    startPeriod: 1
  },
  {
    name: "Fest Random Zones",
    data: "Rate (no clock),Lit zones,Zones,Decay,,Palette;Fx,Bg;!;1;sx=200,ix=0,c1=48,c2=96",
    direction: "reverse",
    startPeriod: 1 / 2
  },
  {
    name: "Fest Ramp",
    data: "Rate (no clock),Curve,Floor,,,Palette,Down;Fx,Bg;!;1;sx=200,ix=128,c1=0",
    direction: "reverse",
    startPeriod: 8,
    previewPeriod: 4
  },
  {
    name: "Fest Laser",
    data: "Rate (no clock),Width,Tail,,,Palette,From center;A,Bg,B;!;1;sx=200,ix=16,c1=96",
    direction: { reverseWith: "o2" },
    startPeriod: 1
  },
  {
    name: "Fest Comet",
    data: "Rate (no clock),Size,Tail,Ease in,,Palette,Mirror;Fx,Bg;!;1;sx=200,ix=8,c1=160,c2=64",
    direction: { reverseWith: "o2" },
    startPeriod: 1
  },
  {
    name: "Fest Rainbow Strobe",
    data: "Rate (no clock),Duty,Hue step,Decay,,,Split;Fx,Bg;!;1;sx=200,ix=60,c1=64,c2=0,pal=11",
    direction: "reverse",
    startPeriod: 1 / 2
  },
  {
    name: "Fest Color Blocks",
    data: "Rate (no clock),Blocks,Crossfade,,,,Mirror;;!;1;sx=200,ix=40,c1=0,pal=11",
    direction: { reverseWith: "o2" },
    startPeriod: 1,
    songColors: "palette"
  },
  {
    name: "Fest Twinkle",
    data: "Rate (no clock),Density,Fade length,,,Palette;Fx,Bg;!;1;sx=200,ix=80,c1=96",
    direction: "reverse",
    startPeriod: 2
  },
  {
    name: "Fest Ripple",
    data: "Rate (no clock),Width,Reach,,,Palette;Fx,Bg;!;1;sx=200,ix=24,c1=128",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Stack Strobe",
    data: "Rate (no clock),Max zones,Flashes per level,Duty,,Palette;Fx,Bg;!;1;sx=200,ix=128,c1=24,c2=60",
    direction: "reverse"
  },
  {
    name: "Fest Odd Even",
    data: "Rate (no clock),Group size,Decay,,,Palette,Two colors;A,Bg,B;!;1;sx=200,ix=16,c1=0",
    direction: "reverse",
    startPeriod: 1 / 2
  },
  {
    name: "Fest Meteor",
    data: "Rate (no clock),Size,Tail,Sparkle,,Palette,Mirror;Fx,Bg;!;1;sx=200,ix=8,c1=200,c2=128",
    direction: { reverseWith: "o2" },
    startPeriod: 1
  },
  {
    name: "Fest Bounce",
    data: "Rate (no clock),Balls,Size,,,Palette,From top;Fx,Bg,Fx 2;!;1;sx=200,ix=128,c1=24",
    direction: "mirror",
    startPeriod: 2
  },
  {
    name: "Fest Sinelon",
    data: "Rate (no clock),Dots,Size,Trail,,Palette,Mirror;Fx,Bg,Fx 2;!;1;sx=200,ix=64,c1=16,c2=128",
    direction: { reverseWith: "o2" },
    startPeriod: 4
  },
  {
    name: "Fest Phaser",
    data: "Rate (no clock),Waves,Sharpness,,,Palette,Mirror,Reverse;Fx,Bg;!;1;sx=200,ix=32,c1=128",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Bars",
    data: "Rate (no clock),Bars,Motion,,,,Mirror;A,,B;;1;sx=200,ix=64,c1=96",
    direction: { reverseWith: "o2" },
    startPeriod: 1
  },
  {
    name: "Fest Waves",
    data: "Rate (no clock),Layers,Depth,,,,;A,Bg,B;;1;sx=200,ix=128,c1=160",
    direction: "reverse",
    startPeriod: 8
  },
  {
    name: "Fest Noise",
    data: "Rate (no clock),Scale,Contrast,,,,;A,Bg,B;;1;sx=200,ix=64,c1=192",
    direction: "reverse",
    startPeriod: 4
  },
  {
    name: "Fest Fire",
    data: "Rate (no clock),Height,Flare,,,,From top;A,Bg,B;;1;sx=200,ix=128,c1=160",
    direction: "mirror",
    startPeriod: 2
  },
  {
    name: "Fest Heartbeat",
    data: "Rate (no clock),Decay,Second,,,Palette;Fx,Bg;!;1;sx=200,ix=128,c1=160",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Lightning",
    data: "Rate (no clock),Flashes,Zone size,,,Palette;Fx,Bg;!;1;sx=200,ix=96,c1=64",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Meter",
    data: "Rate (no clock),Level,Softness,Pulse,,Palette,From center;Fx,Bg;!;1;sx=200,ix=128,c1=16,c2=0",
    direction: { reverseWith: "o2" },
    startPeriod: 1
  },
  { name: "Beat Blink", data: ",Duty cycle;!,!;!;01;ix=128", direction: "reverse", startPeriod: 1 },
  { name: "Beat Strobe", data: ";!,!;!;01", direction: "reverse", startPeriod: 1 },
  { name: "Beat Breathe", data: ";!,!;!;01", direction: "reverse", startPeriod: 4 },
  { name: "Beat Fade", data: ";!,!;!;01", direction: "reverse", startPeriod: 4 },
  {
    name: "Beat Colorloop",
    data: ",Saturation;;;01;ix=255",
    direction: "reverse",
    startPeriod: 8
  },
  { name: "Beat Rainbow", data: ",Size;;", direction: "mirror", startPeriod: 8 },
  { name: "Beat Running", data: ",Wave width;!,!;!", direction: "mirror", startPeriod: 2 },
  { name: "Beat Chase", data: ",Width;!,!,!;!", direction: "mirror", startPeriod: 4 },
  { name: "Beat Scan", data: ",# of dots,,,,,Overlay;!,!;!", direction: "mirror", startPeriod: 2 },
  {
    name: "Beat Scan Dual",
    data: ",# of dots,,,,,Overlay;!,!;!",
    direction: "reverse",
    startPeriod: 2
  },
  { name: "Beat Wipe", data: ";!,!;!", direction: "mirror", startPeriod: 4 },
  { name: "Beat Sweep", data: ";!,!;!", direction: "mirror", startPeriod: 4 },
  { name: "Beat Running Dual", data: ",Wave width;L,!,R;", direction: "reverse", startPeriod: 2 },
  { name: "Beat Tri Wipe", data: ";1,2,3;", direction: "mirror", startPeriod: 4 },
  { name: "Beat Theater", data: ",Gap size;!,!;!", direction: "mirror", startPeriod: 1 / 4 },
  { name: "Beat Dynamic", data: ",,,,,Smooth;;", direction: "reverse", startPeriod: 1 },
  {
    name: "Fest Chase Sparkle",
    data: "Rate (no clock),Width,Sparkles,Trail,,Palette;Fx,Bg,Sparkle;!;1;sx=200,ix=48,c1=96,c2=96",
    direction: "mirror"
  },
  {
    name: "Fest Counter Waves",
    data: "Rate (no clock),Waves,Sharpness,Highlight;A,Bg,B;;1;sx=200,ix=32,c1=64,c2=128",
    direction: "reverse"
  },
  {
    name: "Fest Beam Burst",
    data: "Rate (no clock),Width,Travel,Burst,,Palette,To center;Fx,Bg,Burst;!;1;sx=200,ix=16,c1=160,c2=128",
    direction: { reverseWith: "o2" }
  },
  {
    name: "Fest Note Dots",
    data: "Rate (no clock),Size,Memory;!,Bg,!;!;1;sx=200,ix=32,c1=128",
    direction: "reverse"
  },
  {
    name: "Fest Note Build",
    data: "Rate (no clock),Width,Fade,,Steps,Palette,Shuffle;Fx,Bg,!;!;1;sx=200,ix=200,c1=128,c3=8",
    direction: "mirror",
    restartEvery: "c3"
  },
  {
    name: "Fest Note Ripples",
    data: "Rate (no clock),Width,Memory,Reach;!,Bg,!;!;1;sx=200,ix=24,c1=128,c2=128",
    direction: "reverse"
  },
  {
    name: "Fest Riser Strobe",
    data: "Rate (no clock),Acceleration,Start rate,Duty,,Palette;Fx,Bg;!;1;sx=200,ix=128,c1=32,c2=96",
    direction: "reverse"
  },
  {
    name: "Fest Collide",
    data: "Rate (no clock),Width,Burst,,,Palette;Fx,Bg,Burst;!;1;sx=200,ix=24,c1=64",
    direction: "reverse"
  },
  {
    name: "Fest Shake Fill",
    data: "Rate (no clock),Softness,Shake,Flicker,,Palette,From center;Fx,Bg;!;1;sx=200,ix=16,c1=160,c2=128",
    direction: { reverseWith: "o2" }
  },
  {
    name: "Fest Aurora",
    data: "Rate (no clock),Curtains,Shimmer;!,Bg,!;!;1;sx=200,ix=64,c1=96",
    direction: "reverse"
  },
  {
    name: "Fest Plasma",
    data: "Rate (no clock),Scale,Contrast;!,Bg,!;!;1;sx=200,ix=64,c1=96",
    direction: "reverse"
  },
  {
    name: "Fest Drift",
    data: "Rate (no clock),Size,Particles;!,Bg,!;!;1;sx=200,ix=24,c1=96",
    direction: "reverse"
  },
  {
    name: "Fest Gradient",
    data: "Rate (no clock),Drift,Breathe,Repeats,,,Mirror;!,Bg,!;!;1;sx=200,ix=32,c1=64,c2=0",
    direction: "reverse",
    startPeriod: 4
  },
  {
    name: "Fest Glow",
    data: "Rate (no clock),Depth,Flicker,Color shift,,Palette;Fx,Bg,!;!;1;sx=200,ix=96,c1=48,c2=0",
    direction: "reverse",
    startPeriod: 4
  },
  {
    name: "Fest Hit Hold",
    data: "Rate (no clock),Flash length,Hold level,Fade,,Palette;Hold,Bg,Flash;!;1;sx=200,ix=48,c1=128,c2=96",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Accent",
    data: "Rate (no clock),Decay,Beat level,,Every,Palette;Fx,Bg,Accent;!;1;sx=200,ix=64,c1=64,c3=4",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Sparkle Base",
    data: "Rate (no clock),Density,Sparkle length,Base level,,Palette;Fx,Bg,Sparkle;!;1;sx=200,ix=64,c1=96,c2=160",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Shimmer",
    data: "Rate (no clock),Amount,Scale,Color shift,,Palette;Fx,Bg,!;!;1;sx=200,ix=96,c1=64,c2=0",
    direction: "reverse",
    startPeriod: 4
  },
  {
    name: "Fest Gradient Flip",
    data: "Rate (no clock),Sharpness,Crossfade,,,,Mirror;A,,B;;1;sx=200,ix=64,c1=96",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Hue Drift",
    data: "Rate (no clock),Shift,Spread,Pulse,,Palette;Fx,Bg;!;1;sx=200,ix=96,c1=0,c2=0",
    direction: "reverse",
    startPeriod: 2
  },
  {
    name: "Fest Spotlight",
    data: "Rate (no clock),Width,Softness,Position,Pulse,Palette;Fx,Bg;!;1;sx=200,ix=64,c1=128,c2=128,c3=0",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Ends",
    data: "Rate (no clock),Width,Softness,,Pulse,Palette;Fx,Bg,Far end;!;1;sx=200,ix=96,c1=64,c3=0",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Stripes",
    data: "Rate (no clock),Stripes,Duty,Softness,Pulse,Palette,Two colors;Fx,Bg,B;!;1;sx=200,ix=48,c1=128,c2=32,c3=0",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest White Hit",
    data: "Rate (no clock),Whiteness,Decay,Base level,,Palette;Fx,Bg;!;1;sx=200,ix=200,c1=64,c2=255",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Negative",
    data: "Rate (no clock),Crossfade,,,,Palette;Fx;!;1;sx=200,ix=64",
    direction: "reverse",
    startPeriod: 2
  },
  {
    name: "Fest Blackout",
    data: "Rate (no clock),Dark part,Hit,,,Palette;Fx,Bg;!;1;sx=200,ix=64,c1=160",
    direction: "reverse",
    startPeriod: 4
  },
  {
    name: "Fest Stutter",
    data: "Rate (no clock),Acceleration,Start rate,Gap,,Palette;Fx,Bg;!;1;sx=200,ix=128,c1=32,c2=96",
    direction: "reverse",
    startPeriod: 16,
    previewPeriod: 4
  },
  {
    name: "Fest Crash",
    data: "Rate (no clock),Width,Burst,Wander;A,Bg,B;;1;sx=200,ix=60,c1=110,c2=160",
    direction: "mirror",
    startPeriod: 1
  },
  {
    name: "Fest Cradle",
    data: "Rate (no clock),Size,Swing,Row;A,Bg,B;;1;sx=200,ix=110,c1=160,c2=110",
    direction: "mirror",
    startPeriod: 1
  },
  {
    name: "Fest Echo",
    data: "Rate (no clock),Size,Spread,Length;A,Bg,B;;1;sx=200,ix=120,c1=100,c2=150",
    direction: "mirror",
    startPeriod: 1
  },
  {
    name: "Fest Firework",
    data: "Rate (no clock),Size,Spread,Linger;A,Bg,B;;1;sx=200,ix=70,c1=150,c2=140",
    direction: "mirror",
    startPeriod: 1
  },
  {
    name: "Fest Rope",
    data: "Rate (no clock),Twists,Threads,Kick;A,Bg,B;;1;sx=200,ix=90,c1=120,c2=90",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Tide",
    data: "Rate (no clock),Height,Foam,Variety;A,Bg,B;;1;sx=200,ix=170,c1=140,c2=200",
    direction: "mirror",
    startPeriod: 8,
    previewPeriod: 4
  },
  {
    name: "Fest Curtains",
    data: "Rate (no clock),Folds,Depth,Fine folds;A,Bg,B;;1;sx=200,ix=90,c1=200,c2=140",
    direction: "reverse",
    startPeriod: 8,
    previewPeriod: 4
  },
  {
    name: "Fest Magnet",
    data: "Rate (no clock),Pull,Dots,Tremble;A,Bg,B;;1;sx=200,ix=100,c1=130,c2=140",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Supernova",
    data: "Rate (no clock),Size,Spread,Wander;A,Bg,B;;1;sx=200,ix=60,c1=130,c2=160",
    direction: "mirror",
    startPeriod: 1
  },
  {
    name: "Fest Flood",
    data: "Rate (no clock),Height,Twists,Variety;A,Bg,B;;1;sx=200,ix=190,c1=110,c2=140",
    direction: "mirror",
    startPeriod: 8,
    previewPeriod: 4
  },
  {
    name: "Fest Storm",
    data: "Rate (no clock),Size,Folds,Background;A,Bg,B;;1;sx=200,ix=120,c1=110,c2=90",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Shockwave",
    data: "Rate (no clock),Twists,Push,Width;A,Bg,B;;1;sx=200,ix=90,c1=140,c2=110",
    direction: "reverse",
    startPeriod: 1
  },
  {
    name: "Fest Kaleido",
    data: "Rate (no clock),Folds,Mirrors,Fine folds;A,Bg,B;;1;sx=200,ix=110,c1=120,c2=130",
    direction: "reverse",
    startPeriod: 8,
    previewPeriod: 4
  },
  {
    name: "Fest Big Bang",
    data: "Rate (no clock),Size,Dots,Second color;A,Bg,B;;1;sx=200,ix=50,c1=130,c2=160",
    direction: "mirror",
    startPeriod: 1
  },
  {
    name: "Fest Vortex",
    data: "Rate (no clock),Twists,Pull,Kick;A,Bg,B;;1;sx=200,ix=90,c1=130,c2=90",
    direction: "reverse",
    startPeriod: 1
  }
] as const satisfies readonly EffectEntry[];
// AI: end

/**
 * Look effects (gen_looks.py) play backwards when framed in from both ends or
 * out from the middle (symmetric), and waves, sparks and clouds (flows and random).
 */
export function lookDirection(look: Look): DirectionMode {
  return look.frame !== "STRIP" || ["WAVE", "SPARK", "NOISE"].includes(look.shape)
    ? "reverse"
    : "mirror";
}

/** Name of an effect the app knows (hand-written or generated look). */
export type EffectName = (typeof FEST_EFFECTS)[number]["name"] | LookName;

/** Every effect the app knows, checked. */
export const EFFECTS: readonly EffectDef[] = [
  ...FEST_EFFECTS.map((e) => EffectDefSchema.parse(e)),
  ...(Object.entries(LOOKS) as [LookName, Look][]).map(([name, look]) => ({
    ...EffectDefSchema.parse({ name, data: LOOK_DATA[name], direction: lookDirection(look) }),
    kind: "look" as const
  }))
];

const BY_NAME = new Map(EFFECTS.map((e) => [e.name, e]));

/** The catalog entry of an effect, by its name on the device. */
export const effectDef = (name: string | undefined): EffectDef | undefined =>
  name ? BY_NAME.get(name) : undefined;

/** The look recipe of a look effect. */
export const lookRecipe = (name: string): Look | undefined => (LOOKS as Record<string, Look>)[name];

/**
 * Effects of the festival_fx usermod run on the device's cycle clock: their speed
 * is an exact period in beats, not a speed value. Unknown names with the usermod's
 * prefix (a newer firmware) count too.
 */
export const isClockEffect = (name: string | undefined): boolean =>
  !!effectDef(name) || (!!name && /^(Fest|Beat) /.test(name));

/** Period (beats per cycle) given to a clock effect when it is first picked, unless its entry says otherwise. */
export const DEFAULT_CLOCK_PERIOD = DEFAULT_CLOCK_PERIOD_BEATS;

/** Period (beats per cycle) a clock effect starts with when it is picked. */
export const defaultClockPeriod = (name: string | undefined): number =>
  effectDef(name)?.startPeriod ?? DEFAULT_CLOCK_PERIOD;

/** Period the picker's preview of an effect runs at. */
export const previewPeriod = (name: string): number =>
  effectDef(name)?.previewPeriod ?? defaultClockPeriod(name);

/** Kinds of effects, in the order the effect picker lists them. */
export const EFFECT_GROUPS = [
  "Calm",
  "Still shapes",
  "Texture",
  "Color play",
  "Whole-strip hits",
  "Zone hits",
  "Washes",
  "Blackouts and cuts",
  "Movement",
  "Melody and levels",
  "Generated: sparks and clouds",
  "Generated: moving"
] as const;
export type EffectGroup = (typeof EFFECT_GROUPS)[number];

const GROUP_OF: Partial<Record<EffectName, EffectGroup>> = {
  "Fest Aurora": "Calm",
  "Fest Plasma": "Calm",
  "Fest Noise": "Calm",
  "Fest Fire": "Calm",
  "Fest Waves": "Calm",
  "Fest Gradient": "Calm",
  "Fest Glow": "Calm",
  "Beat Breathe": "Calm",
  "Beat Fade": "Calm",
  "Beat Colorloop": "Calm",
  "Fest Spotlight": "Still shapes",
  "Fest Ends": "Still shapes",
  "Fest Stripes": "Still shapes",
  "Fest Glitter": "Texture",
  "Fest Twinkle": "Texture",
  "Fest Sparkle Base": "Texture",
  "Fest Shimmer": "Texture",
  "Fest Color Step": "Color play",
  "Fest Gradient Flip": "Color play",
  "Fest Hue Drift": "Color play",
  "Beat Dynamic": "Color play",
  "Fest Strobe": "Whole-strip hits",
  "Fest Bump": "Whole-strip hits",
  "Fest Gate": "Whole-strip hits",
  "Fest Alt Strobe": "Whole-strip hits",
  "Fest Rainbow Strobe": "Whole-strip hits",
  "Fest Heartbeat": "Whole-strip hits",
  "Fest Riser Strobe": "Whole-strip hits",
  "Fest Ramp": "Whole-strip hits",
  "Fest Hit Hold": "Whole-strip hits",
  "Fest Accent": "Whole-strip hits",
  "Beat Blink": "Whole-strip hits",
  "Beat Strobe": "Whole-strip hits",
  "Fest Random Zones": "Zone hits",
  "Fest Stack Strobe": "Zone hits",
  "Fest Odd Even": "Zone hits",
  "Fest Lightning": "Zone hits",
  "Fest Color Blocks": "Zone hits",
  "Fest White Hit": "Washes",
  "Fest Negative": "Washes",
  "Fest Blackout": "Blackouts and cuts",
  "Fest Stutter": "Blackouts and cuts",
  "Fest Meter": "Melody and levels",
  "Fest Note Dots": "Melody and levels",
  "Fest Note Build": "Melody and levels",
  "Fest Note Ripples": "Melody and levels",
  "Fest Echo": "Zone hits",
  "Fest Tide": "Calm",
  "Fest Curtains": "Calm",
  "Fest Magnet": "Still shapes",
  "Fest Flood": "Calm",
  "Fest Storm": "Zone hits",
  "Fest Kaleido": "Calm"
};

/**
 * Effects another one covers, left out of the effect picker (with the one that
 * covers them). They stay on the strip, so regions using them play as before.
 */
const COVERED_BY: Partial<Record<EffectName, EffectName>> = {
  "Beat Strobe": "Fest Strobe",
  "Beat Blink": "Fest Strobe",
  "Beat Breathe": "Fest Glow",
  "Beat Colorloop": "Fest Hue Drift",
  "Beat Rainbow": "Fest Hue Drift",
  "Beat Fade": "Fest Color Step",
  "Beat Scan": "Fest Scanner",
  "Beat Scan Dual": "Fest Scanner",
  "Beat Wipe": "Fest Fill Up",
  "Beat Sweep": "Fest Fill Up",
  "Beat Tri Wipe": "Fest Fill Up",
  "Beat Chase": "Fest Step Chase",
  "Fest Comet": "Fest Meteor",
  "Fest Glitter": "Fest Sparkle Base"
};

/**
 * Whether the picker leaves an effect out: one a hand-written effect covers, or
 * a plain generated look (whole strip, steady, one color: a hand-written effect
 * does the same).
 */
export function hiddenInPicker(name: string): boolean {
  const look = lookRecipe(name);
  if (look) return look.frame === "STRIP" && look.env === "HOLD" && look.color === "FX";
  return !!COVERED_BY[name as EffectName];
}

/** The picker group of a clock effect: hand-written ones by kind, looks by whether they travel. */
export function effectGroup(name: string): EffectGroup {
  const look = lookRecipe(name);
  if (look)
    return look.shape === "SPARK" || look.shape === "NOISE"
      ? "Generated: sparks and clouds"
      : "Generated: moving";
  return GROUP_OF[name as EffectName] ?? "Movement";
}

/** What a direction below 0 does to the effect `name` with its options (see DirectionMode). */
export function directionMode(name: string | undefined, effect: WledEffect): DirectionMode {
  const rule = effectDef(name)?.direction;
  if (!rule) return "mirror";
  if (typeof rule === "string") return rule;
  return "reverseWith" in rule
    ? effect[rule.reverseWith]
      ? "reverse"
      : "mirror"
    : effect[rule.mirrorWith]
      ? "mirror"
      : "reverse";
}

/**
 * Cycles after which an effect starts over from an empty or symmetric look: there
 * a mirrored strip can flip unseen. A Note Build phrase (Steps notes); one cycle
 * for the others (a sweep that ends at the far end starts there mirrored).
 */
export function restartCycles(effect: WledEffect): number {
  const key = effectDef(effect.fxName)?.restartEvery;
  return key ? Math.max(2, Math.round(effect[key])) : 1;
}

/**
 * A region's effect made consistent with its catalog entry (found by `fxName`):
 * a clock effect runs on the clock with a period, custom3 stays in its 5 bits,
 * and checkboxes the effect doesn't have are off. Effects the catalog doesn't
 * know (stock WLED ones) are left as they are; the same object when nothing changes.
 */
export function normalizeEffect(effect: WledEffect): WledEffect {
  const def = effectDef(effect.fxName);
  if (!def) return effect;
  const shown = new Set(def.controls.options.map((o) => o.key));
  const next: WledEffect = {
    ...effect,
    clock: true,
    period: effect.period ?? def.startPeriod,
    c3: Math.min(effect.c3, C3_MAX),
    o1: effect.o1 && shown.has("o1"),
    o2: effect.o2 && shown.has("o2"),
    o3: effect.o3 && shown.has("o3")
  };
  const changed = (Object.keys(next) as (keyof WledEffect)[]).some((k) => next[k] !== effect[k]);
  return changed ? next : effect;
}
