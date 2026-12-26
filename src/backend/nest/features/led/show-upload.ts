import { createHash } from "crypto";
import { effectAt, regionClockAt } from "./automation";
import { layerBlendMode, MULTIPLY_BLEND_MODE } from "./led.constants";
import type { Region } from "./led.types";
import type { StripPlace } from "./canvas";
import { withEffectName } from "./effect-names";
import { type Tempo, tempoChanges } from "./tempo";
import { onStrip, StripVariation } from "./variation";
import { glideFrames } from "./show-glide";
import {
  encodeGlideShow,
  encodeSegmentBlock,
  encodeShowUpload,
  GLIDE_FRAME_BYTES,
  GLIDE_HEADER_BYTES,
  GLIDE_MAX_SEGMENTS,
  SHOW_HEADER_BYTES,
  ShowFrame,
  showFrameBytes,
  StreamSegment
} from "./wled.stream";

/** Curves are sampled this often (ms); a sample becomes a keyframe only when the state changed. */
export const SHOW_SAMPLE_MS = 40;

export interface BuiltShow {
  /** The upload body (encodeShowUpload). */
  body: Buffer;
  hash: number;
  /** WLED segments the show drives. */
  segIds: Set<number>;
  /** Over the target's capacity: building stopped there, the body is empty. */
  tooBig?: boolean;
}

export interface ShowTarget {
  deck: number;
  /** The strip's own segments: a region plays on every one, or those in its strip group. */
  ownSegIds: number[];
  /** Where an own segment is in the scene (canvas.ts); null: not in the strip group. */
  placeOf: (segId: number, group?: string) => StripPlace | null;
  /** The device's effect list, when known: effects are found in it by name. */
  effects?: readonly string[];
  /** The firmware takes canvas windows (LRF4 segment blocks). */
  windows: boolean;
  /** The firmware glides between keyframes (LRS3): curves go as their points, not as samples. */
  glides?: boolean;
  /** The WLED segment a region plays on: deck 2 and region layers use overlay segments (undefined: not set up yet). */
  layerId: (segId: number, layer: number) => number | undefined;
  /** The song's own tempo (region periods count its beats), on the regions' time line. */
  tempo: Tempo;
  variation?: StripVariation;
  /** The most bytes the device takes (none: no limit). */
  capacity?: number;
}

/**
 * A deck song's whole show for one strip, as DJ mode plays it live (deck-mix.service
 * deviceState): per segment and region layer the region that started last, at full
 * level and the song's own tempo (the device scales both by the deck's level and
 * rate). Null while an overlay segment it needs isn't set up yet.
 */
export function buildShow(regions: Region[], target: ShowTarget): BuiltShow | null {
  const steps = buildShowSteps(regions, target);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** buildShow() in steps of well under 1 ms: a show takes up to 0.5 s, and the lights go on meanwhile. */
export function* buildShowSteps(
  regions: Region[],
  target: ShowTarget
): Generator<void, BuiltShow | null> {
  // WLED segment -> the own segment it lies on, and its regions in start order
  const lanes = new Map<number, { base: number; lane: Region[] }>();
  const format = target.windows ? 4 : 3;
  for (const r of regions) {
    const layer = r.layer ?? 0;
    if (target.deck > 0 && layer > 0) continue; // deck 2 plays its base layer only
    if (r.hidden) continue;
    for (const segId of target.ownSegIds) {
      if (r.stripGroup && !target.placeOf(segId, r.stripGroup)) continue;
      const id = target.layerId(segId, layer);
      if (id === undefined) return null;
      const known = lanes.get(id);
      if (known) known.lane.push(r);
      else lanes.set(id, { base: segId, lane: [r] });
    }
  }
  const state = (
    segId: number,
    base: number,
    region: Region | undefined,
    t: number
  ): StreamSegment => {
    if (!region) return { segId };
    const place = target.placeOf(base, region.stripGroup) ?? { flip: false };
    const tRel = Math.max(0, t - region.startMs);
    const own = target.effects ? withEffectName(region.effect, target.effects) : region.effect;
    const effect = effectAt(own, region.automation, tRel);
    const multiply = layerBlendMode(region) === MULTIPLY_BLEND_MODE || undefined;
    if (!effect.clock || !effect.period)
      return onStrip({ segId, effect, multiply }, region.spread, place, target.variation);
    const clock = regionClockAt(region, target.tempo, tRel);
    return onStrip(
      {
        segId,
        effect,
        clock: { periodMs: clock.periodMs, position: clock.position },
        hold: clock.hold || undefined,
        reverse: clock.mirrored || undefined,
        multiply
      },
      region.spread,
      place,
      target.variation
    );
  };

  if (target.glides) return yield* buildGlideShow(target, lanes, state);

  const maxFrames = ((target.capacity ?? Infinity) - SHOW_HEADER_BYTES) / showFrameBytes(format);
  const frames: { ms: number; block: Buffer }[] = [];
  for (const [segId, { base, lane }] of lanes) {
    const times = [...new Set(lane.flatMap((r) => [r.startMs, r.endMs]))].sort((a, b) => a - b);
    let last: Buffer | null = null;
    // a curve sample only when the state changed; region boundaries always (they set the phase)
    const emit = (ms: number, segment: StreamSegment, sample = false) => {
      const block = encodeSegmentBlock(segment, format);
      if (sample && last && sameState(last, block)) return;
      frames.push({ ms, block });
      last = block;
    };
    for (const [i, t] of times.entries()) {
      // on overlap the region that started last wins (regions come in start order)
      const owner = lane.filter((r) => r.startMs <= t && t < r.endMs).at(-1);
      emit(t, state(segId, base, owner, t));
      const until = times[i + 1] ?? owner?.endMs ?? t;
      if (owner?.effect.clock && !owner.automation)
        for (const s of tempoChanges(target.tempo, t, until))
          emit(s, state(segId, base, owner, s), true);
      if (owner?.automation) {
        for (let s = t + SHOW_SAMPLE_MS; s < until; s += SHOW_SAMPLE_MS) {
          emit(s, state(segId, base, owner, s), true);
          yield;
        }
      }
      // most shows with curves are: sampling the rest would hold up every strip for 0.2 s and more
      if (frames.length > maxFrames)
        return { body: Buffer.alloc(0), hash: 0, segIds: new Set(lanes.keys()), tooBig: true };
    }
  }
  frames.sort((a, b) => a.ms - b.ms); // stable: a segment's frames keep their order

  const content = encodeShowUpload(target.deck, 0, frames, format);
  const hash = createHash("sha1").update(content).digest().readUInt32LE(0);
  return {
    body: encodeShowUpload(target.deck, hash, frames, format),
    hash,
    segIds: new Set(lanes.keys())
  };
}

/** The show for firmware that glides: far fewer keyframes, shared by segments that show the same. */
function* buildGlideShow(
  target: ShowTarget,
  lanes: Map<number, { base: number; lane: Region[] }>,
  state: (segId: number, base: number, region: Region | undefined, t: number) => StreamSegment
): Generator<void, BuiltShow> {
  const segIds = new Set(lanes.keys());
  const tooBig = { body: Buffer.alloc(0), hash: 0, segIds, tooBig: true };
  if ([...segIds].some((id) => id >= GLIDE_MAX_SEGMENTS)) return tooBig;
  const maxFrames = ((target.capacity ?? Infinity) - GLIDE_HEADER_BYTES) / GLIDE_FRAME_BYTES;
  // segments with the same regions at the same place show the same: worked out once
  const alike = new Map<string, { base: number; lane: Region[]; segments: number }>();
  for (const [segId, { base, lane }] of lanes) {
    const groups = [...new Set(lane.map((r) => r.stripGroup))];
    const key = JSON.stringify([lane.map((r) => r.id), groups.map((g) => target.placeOf(base, g))]);
    const known = alike.get(key);
    if (known) known.segments |= 1 << segId;
    else alike.set(key, { base, lane, segments: 1 << segId });
  }
  const frames: (ShowFrame & { segments: number })[] = [];
  for (const { base, lane, segments } of alike.values()) {
    const times = [...new Set(lane.flatMap((r) => [r.startMs, r.endMs]))].sort((a, b) => a - b);
    for (const [i, t] of times.entries()) {
      // on overlap the region that started last wins (regions come in start order)
      const owner = lane.filter((r) => r.startMs <= t && t < r.endMs).at(-1);
      // id 0 in every block: the frame's mask names the segments
      const known = new Map<number, Buffer>();
      const at = (ms: number) => {
        let block = known.get(ms);
        if (!block) known.set(ms, (block = encodeSegmentBlock(state(0, base, owner, ms), 4)));
        return block;
      };
      const curves = Object.values(owner?.automation ?? {}).flat();
      const until = times[i + 1] ?? owner?.endMs ?? t;
      const retimed = owner?.effect.clock ? tempoChanges(target.tempo, t, until) : [];
      const stretch =
        curves.length || retimed.length
          ? yield* glideFrames(
              t,
              until,
              [...curves.map((k) => owner!.startMs + k.t), ...retimed],
              at,
              !!owner!.automation?.dir?.length
            )
          : [{ ms: t, block: at(t) }];
      for (const frame of stretch) frames.push({ ...frame, segments });
      yield;
      if (frames.length > maxFrames) return tooBig;
    }
  }
  const sorted = frames.sort((a, b) => a.ms - b.ms);
  const body = encodeGlideShow(target.deck, 0, sorted);
  if (body.length > (target.capacity ?? Infinity)) return tooBig;
  const hash = createHash("sha1").update(body).digest().readUInt32LE(0);
  body.writeUInt32LE(hash, 8);
  return { body, hash, segIds };
}

/** Regions lists as JSON: long, and the same one for every strip. */
const regionsJson = new WeakMap<Region[], string>();

/** All a show is built from, to tell whether it has to be built again. */
export function showInputs(regions: Region[], target: ShowTarget): string {
  const groups = [...new Set(regions.map((r) => r.stripGroup))];
  const layers = target.deck > 0 ? [0] : [...new Set(regions.map((r) => r.layer ?? 0))];
  let json = regionsJson.get(regions);
  if (!json) regionsJson.set(regions, (json = JSON.stringify(regions)));
  const place = JSON.stringify([
    target,
    target.ownSegIds.map((id) => [
      groups.map((group) => target.placeOf(id, group)),
      layers.map((layer) => target.layerId(id, layer))
    ])
  ]);
  return place + json;
}

/** Same state, apart from the cycle position (a running clock gets there by itself). */
function sameState(a: Buffer, b: Buffer): boolean {
  return a.subarray(0, 24).equals(b.subarray(0, 24)) && a.subarray(28).equals(b.subarray(28));
}
