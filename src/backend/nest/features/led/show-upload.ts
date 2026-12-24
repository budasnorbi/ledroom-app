import { createHash } from "crypto";
import { effectAt, regionClockAt } from "./automation";
import { layerBlendMode, MULTIPLY_BLEND_MODE } from "./led.constants";
import type { Region } from "./led.types";
import type { StripPlace } from "./canvas";
import { withEffectName } from "./effect-names";
import { onStrip, StripVariation } from "./variation";
import {
  encodeSegmentBlock,
  encodeShowUpload,
  SHOW_HEADER_BYTES,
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
  /** The WLED segment a region plays on: deck 2 and region layers use overlay segments (undefined: not set up yet). */
  layerId: (segId: number, layer: number) => number | undefined;
  /** The song's own tempo: region periods count its beats. */
  songBpm: number;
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
  const beatMs = 60000 / target.songBpm;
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
    const clock = regionClockAt(region, beatMs, tRel);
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
      if (owner?.automation) {
        const until = times[i + 1] ?? owner.endMs;
        for (let s = t + SHOW_SAMPLE_MS; s < until; s += SHOW_SAMPLE_MS)
          emit(s, state(segId, base, owner, s), true);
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

/** All a show is built from, to tell whether it has to be built again. */
export function showInputs(regions: Region[], target: ShowTarget): string {
  const groups = [...new Set(regions.map((r) => r.stripGroup))];
  const layers = target.deck > 0 ? [0] : [...new Set(regions.map((r) => r.layer ?? 0))];
  return JSON.stringify([
    regions,
    target,
    target.ownSegIds.map((id) => [
      groups.map((group) => target.placeOf(id, group)),
      layers.map((layer) => target.layerId(id, layer))
    ])
  ]);
}

/** Same state, apart from the cycle position (a running clock gets there by itself). */
function sameState(a: Buffer, b: Buffer): boolean {
  return a.subarray(0, 24).equals(b.subarray(0, 24)) && a.subarray(28).equals(b.subarray(28));
}
