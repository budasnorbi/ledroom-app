import { MAX_OBJECT_LINES, MAX_REGION_LAYER, MAX_STAGE_NAME } from "./led.constants";
import z from "zod";

const Byte = z.number().int().min(0).max(255);

/** 8-bit RGB triplet, as WLED's JSON API expects in `seg.col`. */
export const RgbSchema = z.tuple([Byte, Byte, Byte]);

/**
 * Native WLED effect settings for one segment. Field names mirror the WLED JSON
 * API (`/json/state` → `seg[]`) so the object can be sent as-is.
 */
export const WledEffectSchema = z.object({
  fx: z.number().int().min(0),
  /**
   * App-only: the effect's name on the device when it was picked, so regions find
   * their effect again when a firmware lays out its effect list differently
   * (see effect-names.ts).
   */
  fxName: z.string().optional(),
  sx: Byte,
  ix: Byte,
  c1: Byte,
  c2: Byte,
  c3: Byte,
  o1: z.boolean(),
  o2: z.boolean(),
  o3: z.boolean(),
  pal: z.number().int().min(0),
  col: z.tuple([RgbSchema, RgbSchema, RgbSchema]),
  bri: Byte.optional(),
  /**
   * App-only: effect cycle length in beats of the song (1 = one beat, 1/16 = a
   * sixteenth of a beat). For regular WLED effects `sx` holds the closest speed.
   * Not part of the WLED API.
   */
  period: z.number().positive().max(4096).optional(),
  /**
   * App-only: the period follows the region's length: one cycle per
   * 1/`periodFit` of the region (1 = the whole region), kept when it is resized.
   */
  periodFit: z.number().int().min(1).max(64).optional(),
  /**
   * App-only: cycle position (0..1) at the region start. Lines the cycles up
   * with the song's bars when the region starts mid-bar (see alignToBars).
   */
  phase: z.number().min(0).max(1).optional(),
  /**
   * App-only: cycles already run at the region start, for the second half of a
   * split region: it goes on where the first one stops (region-split.ts). Counts
   * instead of `phase`, and isn't lined up with the bars.
   */
  startCycle: z.number().optional(),
  /**
   * App-only: effect runs on the device's cycle clock (festival_fx usermod), so
   * `period` is sent as an exact cycle length instead of being mapped to `sx`.
   */
  clock: z.boolean().optional(),
  /**
   * App-only: direction and speed share of the cycle clock, -1..1 (1 = forward,
   * -1 = backward at full speed, 0 = standing still). Set by the direction curve.
   */
  dir: z.number().min(-1).max(1).optional(),
  /**
   * App-only: on an upper layer, "darken" multiplies the layers under it instead
   * of adding light (white = untouched, black = cut); the region's brightness is
   * how strongly.
   */
  blend: z.enum(["darken"]).optional()
});

/** Automatable region parameters (see automation.ts). */
export const AutomationParamSchema = z.enum([
  "period",
  "sx",
  "ix",
  "c1",
  "c2",
  "c3",
  "bri",
  "dir",
  "col0",
  "col1",
  "col2"
]);

/** One curve point: ms from the region start, value (number or color), bend to the next point. */
export const KeyframeSchema = z.object({
  t: z.number().min(0),
  v: z.union([z.number(), RgbSchema]),
  bend: z.number().min(-1).max(1)
});

/** Keyframes per parameter, sorted by time. */
export const AutomationSchema = z.partialRecord(AutomationParamSchema, z.array(KeyframeSchema));

/** How a region spreads over the scene's strips (see canvas.ts). */
export const SpreadSchema = z.enum(["flow", "step"]);

/**
 * When a region plays and on which layer: what every region has, a linked child too.
 * A region names no strip: it plays on whatever scene (stage) is on, or on the
 * strips a group has there.
 */
export const RegionPlacementSchema = z.object({
  id: z.string(),
  songId: z.string(),
  startMs: z.number().min(0),
  endMs: z.number().min(0),
  /**
   * Layer: 0 (or none) plays on the strips' own segments; higher layers play on overlay
   * segments over the same LEDs, blended (screen), so regions on different
   * layers may overlap.
   */
  layer: z.number().int().min(0).max(MAX_REGION_LAYER).optional(),
  /** Regions grouped together share this id: selected, moved and copied as one. */
  groupId: z.string().optional(),
  /** The strip group (StripGroupSchema) it plays on; none = every strip. */
  stripGroup: z.string().optional(),
  /** Eye off on the waveform: plays nothing (strip and preview), stays in the show. */
  hidden: z.boolean().optional()
});

/** A region with its own look: name, effect, how it spreads, curves. */
export const ParentRegionSchema = RegionPlacementSchema.extend({
  /** Name shown on the waveform; required. */
  label: z.string().trim().min(1),
  effect: WledEffectSchema,
  /**
   * "flow": one effect runs through all strips; "step": every strip is one big
   * pixel of it; none: every strip plays the whole effect.
   */
  spread: SpreadSchema.optional(),
  automation: AutomationSchema.optional()
});

/**
 * A linked copy ("child"): only its own placement and its parent; its look is
 * the parent's, fitted to its length and bars (resolveChild()). Unknown keys
 * (a resolved child's look) are stripped.
 */
export const ChildRegionSchema = RegionPlacementSchema.extend({ parentId: z.string() });

/** A region as stored and sent to the backend: a child (placement and parent only) or a region with its own look. */
export const StoredRegionSchema = z.union([ChildRegionSchema, ParentRegionSchema]);

/** Stored region payload accepted from the renderer — id optional (assigned on insert). */
export const RegionInputSchema = z.union([
  ChildRegionSchema.extend({ id: z.string().optional() }),
  ParentRegionSchema.extend({ id: z.string().optional() })
]);

/** A region as every reader sees it: a child resolved to its parent's look, `parentId` kept. */
export const RegionSchema = ParentRegionSchema.extend({ parentId: z.string().optional() });

/** Effect/palette/segment metadata read from a WLED device's JSON API. */
export const WledCatalogSchema = z.object({
  name: z.string(),
  ver: z.string(),
  mac: z.string().optional(),
  ledCount: z.number().int().min(0),
  /** Device frame time (1000 / target fps); some effect timings depend on it. */
  frameTimeMs: z.number().positive(),
  /** Device is set up as a 2D matrix (2D-only effects need this). */
  is2D: z.boolean(),
  /** `/json/eff` — effect names, index = effect id. */
  effects: z.array(z.string()),
  /** `/json/fxdata` — per-effect UI metadata string, index = effect id. */
  fxdata: z.array(z.string()),
  /** `/json/pal` — palette names, index = palette id. */
  palettes: z.array(z.string()),
  segments: z.array(
    z.object({ id: z.number(), start: z.number(), stop: z.number(), name: z.string().optional() })
  ),
  /** Most segments the device supports (`info.leds.maxseg`). */
  maxSegments: z.number().int().min(1),
  /**
   * `/json/palx` palette definitions by palette id: gradient stops `[pos, r, g, b]`
   * or color-slot keywords ("c1".."c3", "r"). Empty if the device didn't serve them.
   */
  paletteDefs: z.record(z.string(), z.array(z.union([z.array(z.number()), z.string()]))),
  /** The strip didn't answer: this is the effect list it gave last time (saved on disk). */
  offline: z.boolean().optional()
});

/** How a strip varies the show (see variation.ts). */
export const StripVariationSchema = z.object({
  /** Plays its segments backwards. */
  mirror: z.boolean(),
  /** Cycles shifted by this share of a cycle (0..1). */
  offset: z.number().min(0).max(1),
  /** Main and accent color swapped. */
  swapColors: z.boolean(),
  /**
   * What white is sent as, so that colors look as picked: a strip's blue LEDs are stronger
   * than a screen's, and purple turns blue on it. Unset: colors go out as they are.
   */
  white: RgbSchema.optional()
});

export const WledDeviceSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  host: z.string().min(1),
  /** WLED MAC (`/json/info` mac): lets discovery update `host` when the device gets a new IP. */
  mac: z.string().nullable().optional(),
  /**
   * Extra lead (ms) on top of the measured delay to the LEDs: effects are sent
   * this much earlier still (e.g. speakers far away: about 3 ms per metre).
   */
  latencyMs: z.number().int().min(0).max(1000),
  /** What a segment does when no region covers it: switch off, or keep the last effect. */
  idle: z.enum(["off", "keep"]),
  /**
   * Where the device's LED strip hangs on the stage plan (world px, strip center;
   * null = not placed yet) and its rotation in degrees.
   */
  x: z.number().nullable(),
  y: z.number().nullable(),
  rotation: z.number(),
  /** Wired backwards: its first LED is at the far end (a strip in an object: see its line). */
  flip: z.boolean().optional(),
  /** The strip groups it is in on this stage (set by saveStripGroups, not by an edit of the strip). */
  groups: z.array(z.string()).optional(),
  /** The strip's variation of the show (none = the show as it is). */
  variation: StripVariationSchema.nullable().optional()
});

/** An address as typed or pasted from a browser ("http://10.0.0.5/settings"): only its host. */
export const HostSchema = z
  .string()
  .transform((typed) => typed.trim().replace(/^\w+:\/\/|\/.*$/g, ""));

export const WledDeviceInputSchema = WledDeviceSchema.extend({
  id: z.string().optional(),
  host: HostSchema.pipe(z.string().min(1))
});

/**
 * One line of a stage object: LEDs `start`..`start + count` of a device's strip,
 * or, with no device (""), a gap: empty space `count` LEDs long.
 */
export const StageLineSchema = z.object({
  deviceId: z.string(),
  start: z.number().int().min(0),
  count: z.number().int().min(1),
  /** Degrees this line turns from the one before (clockwise; the first: from the object's rotation). */
  turn: z.number(),
  /** Wired backwards: the line's first LED is at its end. */
  flip: z.boolean().optional(),
  /** The strip groups the line is in. */
  groups: z.array(z.string()).optional()
});

/**
 * A shape on the stage plan built from lines (e.g. a room's 4 walls), each a
 * strip or part of one, from any devices. Its lines in order are the canvas
 * effects spread over (canvas.ts).
 */
export const StageObjectSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  /** Center on the stage plan (world px) and rotation in degrees. */
  x: z.number(),
  y: z.number(),
  rotation: z.number(),
  lines: z.array(StageLineSchema).min(1).max(MAX_OBJECT_LINES)
});

/** A saved stage (the room, a club): the strips the show plays on there and its plan's objects. */
export const StageSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(MAX_STAGE_NAME),
  /** In order: strips in no object are laid end to end like this (canvas.ts). */
  deviceIds: z.array(z.string()),
  /** Where each strip hangs on this stage's plan (a strip on several stages has a place on each). */
  placements: z
    .record(
      z.string(),
      z.object({
        x: z.number().nullable(),
        y: z.number().nullable(),
        rotation: z.number(),
        flip: z.boolean().optional(),
        groups: z.array(z.string()).optional()
      })
    )
    .default({}),
  objects: z.array(StageObjectSchema)
});

/**
 * A named group of strips regions can play on ("Left wall"). One list for all
 * stages, so a show keeps its groups when it moves; which strips are in a group is
 * each stage's own (`groups` on its lines and placements).
 */
export const StripGroupSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(MAX_STAGE_NAME)
});

/** The saved stages and the one the app plays on. */
export const StagesSchema = z.object({
  activeId: z.string(),
  groups: z.array(StripGroupSchema).default([]),
  stages: z.array(StageSchema).min(1)
});

/**
 * Per-song settings the user keeps: the song's own colors (over the cover's and
 * the generator's) and where its show is in the review.
 */
export const SongSettingsSchema = z.object({
  songId: z.string(),
  /** Main and accent color picked for the song; null = chosen automatically. */
  palette: z.tuple([RgbSchema, RgbSchema]).nullable().optional(),
  /** Colors used in the song's regions, newest first: the color picker offers them again. */
  colors: z.array(RgbSchema).optional(),
  /** Review of the song's show: approved (kept by batch runs), redo (with a note), edited by hand. */
  review: z.enum(["approved", "redo", "edited"]).nullable().optional(),
  /** The DJ checked where the plain-color arrangement's regions start: effects may go on them. */
  arrangementOk: z.boolean().optional(),
  note: z.string().optional()
});

/** Calm, build or drop: the music under a region, as the generator sees it. */
export const SectionKindSchema = z.enum(["calm", "build", "drop"]);

const PhraseKindSchema = z.enum(["intro", "calm", "build", "drop", "break", "outro"]);
const PlanParamSchema = z.enum(["ix", "c1", "c2", "c3"]);

/** A look of a region (effect, settings, curves) as it is logged (show-example.ts). */
const PlanLookSchema = z.object({
  effect: z.string(),
  params: z.partialRecord(PlanParamSchema, z.number()),
  options: z.partialRecord(z.enum(["o2", "o3"]), z.boolean()),
  curves: z.array(
    z.object({
      param: z.enum(["bri", "ix", "c1", "c2", "c3"]),
      points: z.array(z.object({ at: z.number(), v: z.number(), bend: z.number() }))
    })
  )
});

/** A region the DJ made, with the music under it (logged as training data, show-log.ts). */
export const ExampleRegionSchema = z.object({
  kind: PhraseKindSchema,
  startBeat: z.number().int().optional(),
  beats: z.number(),
  energy: z.number(),
  bass: z.number(),
  phrase: z.string().optional(),
  phraseBeat: z.number().int().optional(),
  fill: z.boolean().optional(),
  look: PlanLookSchema,
  speed: z.number()
});
