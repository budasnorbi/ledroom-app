import { createHash } from "crypto";
import { effectAt, regionClockAt } from "./automation";
import type { Region } from "./led.types";
import { playsOn, segIdsOf } from "./region-targets";
import { StripVariation, withVariation } from "./variation";
import { encodeSegmentBlock, encodeShowUpload, StreamSegment } from "./wled.stream";

/** Curves are sampled this often (ms); a sample becomes a keyframe only when the state changed. */
export const SHOW_SAMPLE_MS = 40;

export interface BuiltShow {
  /** The upload body (encodeShowUpload). */
  body: Buffer;
  hash: number;
  /** WLED segments the show drives. */
  segIds: Set<number>;
}

export interface ShowTarget {
  deviceId: string;
  deck: number;
  /** The strip's own segment ids (segIdsOf). */
  ownSegIds: number[];
  /** The WLED segment a region plays on: deck 2 and region layers use overlay segments (undefined: not set up yet). */
  layerId: (segId: number, layer: number) => number | undefined;
  /** The song's own tempo: region periods count its beats. */
  songBpm: number;
  variation?: StripVariation;
}

/**
 * A deck song's whole show for one strip, as DJ mode plays it live (deck-mix.service
 * deviceState): per segment and region layer the region that started last, at full
 * level and the song's own tempo (the device scales both by the deck's level and
 * rate). Null while an overlay segment it needs isn't set up yet.
 */
export function buildShow(regions: Region[], target: ShowTarget): BuiltShow | null {
  const lanes = new Map<number, Region[]>(); // WLED segment -> its regions, in start order
  for (const r of regions) {
    const layer = r.layer ?? 0;
    if (target.deck > 0 && layer > 0) continue; // deck 2 plays its base layer only
    if (r.hidden || !playsOn(r, target.deviceId)) continue;
    for (const segId of segIdsOf(r, target.ownSegIds)) {
      const id = target.layerId(segId, layer);
      if (id === undefined) return null;
      lanes.set(id, [...(lanes.get(id) ?? []), r]);
    }
  }
  const beatMs = 60000 / target.songBpm;
  const state = (segId: number, region: Region | undefined, t: number): StreamSegment => {
    if (!region) return { segId };
    const tRel = Math.max(0, t - region.startMs);
    const effect = effectAt(region.effect, region.automation, tRel);
    if (!effect.clock || !effect.period) return withVariation({ segId, effect }, target.variation);
    const clock = regionClockAt(region, beatMs, tRel);
    return withVariation(
      {
        segId,
        effect,
        clock: { periodMs: clock.periodMs, position: clock.position },
        hold: clock.hold || undefined,
        reverse: clock.mirrored || undefined
      },
      target.variation
    );
  };

  const frames: { ms: number; block: Buffer }[] = [];
  for (const [segId, lane] of lanes) {
    const times = [...new Set(lane.flatMap((r) => [r.startMs, r.endMs]))].sort((a, b) => a - b);
    let last: Buffer | null = null;
    // a curve sample only when the state changed; region boundaries always (they set the phase)
    const emit = (ms: number, segment: StreamSegment, sample = false) => {
      const block = encodeSegmentBlock(segment);
      if (sample && last && sameState(last, block)) return;
      frames.push({ ms, block });
      last = block;
    };
    times.forEach((t, i) => {
      // on overlap the region that started last wins (regions come in start order)
      const owner = lane.filter((r) => r.startMs <= t && t < r.endMs).at(-1);
      emit(t, state(segId, owner, t));
      if (!owner?.automation) return;
      const until = times[i + 1] ?? owner.endMs;
      for (let s = t + SHOW_SAMPLE_MS; s < until; s += SHOW_SAMPLE_MS)
        emit(s, state(segId, owner, s), true);
    });
  }
  frames.sort((a, b) => a.ms - b.ms); // stable: a segment's frames keep their order

  const content = encodeShowUpload(target.deck, 0, frames);
  const hash = createHash("sha1").update(content).digest().readUInt32LE(0);
  return {
    body: encodeShowUpload(target.deck, hash, frames),
    hash,
    segIds: new Set(lanes.keys())
  };
}

/** Same state, apart from the cycle position (a running clock gets there by itself). */
function sameState(a: Buffer, b: Buffer): boolean {
  return a.subarray(0, 24).equals(b.subarray(0, 24)) && a.subarray(28).equals(b.subarray(28));
}
