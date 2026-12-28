import { Injectable, Logger } from "@nestjs/common";
import { performance } from "perf_hooks";
import {
  DJ_LAYER_SEGMENT_NAME,
  isAppSegment,
  OVERLAY_BLEND_MODE,
  regionLayerSegmentName
} from "./led.constants";
import { WledDevice } from "./led.types";
import { SeenSegment, WledClient } from "./wled.client";

/** Wait before setting up a device's overlay segments again after a failure (ms). */
const RETRY_MS = 30000;
/** The same after a device didn't answer: it may be back before that request timed out (ms). */
const UNANSWERED_RETRY_MS = 5000;
/** The sets from the lowest up: deck 2 lies over deck 1's layers, whose darkening is not for it. */
const FROM_BELOW = [regionLayerSegmentName(1), regionLayerSegmentName(2), DJ_LAYER_SEGMENT_NAME];
/** Time for a device to make newly set-up segments before its reported state must show them (ms). */
const SETTLE_MS = 3000;

/**
 * Overlay segments: WLED segments over the same LEDs as a strip's own segments,
 * blended over them (screen), one set per name (DJ mode's deck 2, each region
 * layer). Found by name on the device and reused, or created on first use.
 * Set-ups on one device run one after the other: new segments get the next free
 * ids, so two at once would claim the same ones. WLED doesn't keep segments made
 * at run time over a reboot: when a device reports its state without them, they
 * are set up again on next use.
 */
@Injectable()
export class LayerSegments {
  private readonly logger = new Logger(LayerSegments.name);
  /** Per "host|name": overlay segment id for each of the strip's own segment ids. */
  private readonly maps = new Map<string, Map<number, number>>();
  private readonly failedAt = new Map<string, number>();
  /** Sets that failed as the device didn't answer: tried again as soon as it reports. */
  private readonly unanswered = new Set<string>();
  /** The set-up running (or last run) per host. */
  private readonly queue = new Map<string, Promise<void>>();
  private readonly pending = new Set<string>();
  /** When each overlay set was last set up (performance.now()). */
  private readonly setUpAt = new Map<string, number>();

  constructor(private readonly wled: WledClient) {
    // the strip's own segments were cut anew in WLED: the overlays lie on the old ones
    wled.onOwnSegmentsChanged((host) => {
      for (const key of this.maps.keys()) if (key.split("|")[0] === host) this.maps.delete(key);
    });
    wled.onSegments((host, segments, back) => this.check(host, segments, back));
  }

  /** Forgets the overlay sets of `host` the device no longer has (it rebooted, or they were deleted). */
  private check(host: string, segments: SeenSegment[], back = false): void {
    for (const key of this.unanswered) {
      if (key.split("|")[0] !== host) continue;
      this.unanswered.delete(key);
      this.failedAt.delete(key);
    }
    for (const [key, map] of this.maps) {
      const [keyHost, name] = key.split("|");
      if (keyHost !== host) continue;
      // a state sent before the device made the new segments doesn't count; one read after it
      // connected anew does: the set-up may have gone into the connection that was dead
      if (!back && performance.now() - (this.setUpAt.get(key) ?? -Infinity) < SETTLE_MS) continue;
      const gone = [...map.values()].some(
        (id) => !segments.some((s) => s.id === id && s.name === name)
      );
      if (!gone) continue;
      this.maps.delete(key);
      this.logger.log(`${host}: "${name}" segments are gone, set up again on next use`);
    }
  }

  /** The overlay segment for a strip segment, once set up (undefined: not yet). */
  get(host: string, name: string, segId: number): number | undefined {
    return this.maps.get(`${host}|${name}`)?.get(segId);
  }

  /** The strip's own segment under overlay segment `id` (an own segment: itself). */
  baseOf(host: string, id: number): number {
    for (const [key, map] of this.maps) {
      if (key.split("|")[0] !== host) continue;
      for (const [baseId, layerId] of map) if (layerId === id) return baseId;
    }
    return id;
  }

  /** Forget what was set up (the devices' segments may have changed). */
  clear(): void {
    this.maps.clear();
    this.failedAt.clear();
    this.unanswered.clear();
  }

  /** Sets up the `name` overlay segments on a device (in the background, once). */
  ensure(device: WledDevice, name: string): void {
    const key = `${device.host}|${name}`;
    if (this.maps.has(key) || this.pending.has(key)) return;
    const waitMs = this.unanswered.has(key) ? UNANSWERED_RETRY_MS : RETRY_MS;
    if (performance.now() - (this.failedAt.get(key) ?? -Infinity) < waitMs) return;
    this.unanswered.delete(key);
    this.pending.add(key);
    const run = (this.queue.get(device.host) ?? Promise.resolve())
      .then(() => this.setUp(device, name, key))
      .finally(() => this.pending.delete(key));
    this.queue.set(device.host, run);
  }

  /** Resolves once the set-ups started on a device are done. */
  idle(host: string): Promise<void> {
    return this.queue.get(host) ?? Promise.resolve();
  }

  private async setUp(device: WledDevice, name: string, key: string): Promise<void> {
    let answered = false;
    try {
      const catalog = await this.wled.getCatalog(device, "segments");
      // the saved copy of an unreachable strip: its segments may be gone, and nothing can be made
      if (catalog.offline) throw new Error("the device does not answer");
      answered = true;
      // up to 0.15 segments don't blend: one switched off paints the strip's own segments black
      if (/^0\.(\d|1[0-5])\./.test(catalog.ver))
        throw new Error(`WLED ${catalog.ver} can't blend segments, layers need version 16`);
      const own = catalog.segments.filter((s) => !isAppSegment(s.name));
      // WLED blends in the order of the ids, and a darkening layer must lie over the layer under
      // it: segments of a set above that were made first become this one's, it gets new ones
      const above = FROM_BELOW.slice(FROM_BELOW.indexOf(name) + 1);
      const existing = catalog.segments
        .filter((s) => s.name === name || above.includes(s.name ?? ""))
        .sort((a, b) => a.id - b.id);
      const map = new Map<number, number>();
      const missing: typeof own = [];
      for (const s of own) {
        const layer = existing.find((l) => l.start === s.start && l.stop === s.stop);
        if (layer) map.set(s.id, layer.id);
        else missing.push(s);
      }
      // the set's segments on bounds the strip no longer has are moved, not left behind
      const used = new Set(map.values());
      const spare = existing.filter((l) => !used.has(l.id)).map((l) => l.id);
      const added = Math.max(0, missing.length - spare.length);
      if (catalog.segments.length + added > catalog.maxSegments) {
        throw new Error(
          `${added} more segments needed, the device allows ${catalog.maxSegments} in all`
        );
      }
      // the free ids in order: a segment deleted in WLED leaves a gap in the list, and WLED
      // appends the ones after the last
      const taken = new Set(catalog.segments.map((s) => s.id));
      let next = 0;
      for (const s of missing) {
        const moved = spare.shift();
        if (moved !== undefined) {
          map.set(s.id, moved);
          continue;
        }
        while (taken.has(next)) next++;
        map.set(s.id, next++);
      }
      const sent = this.wled.setLayerSegments(
        device,
        [...map].map(([baseId, id]) => {
          const s = own.find((o) => o.id === baseId)!;
          return { id, start: s.start, stop: s.stop, name, blendMode: OVERLAY_BLEND_MODE };
        })
      );
      if (sent === false) return; // the strip left the stage: again once it is back
      const mine = new Set(map.values());
      for (const l of existing)
        if (l.name !== name && mine.has(l.id)) this.maps.delete(`${device.host}|${l.name}`);
      this.maps.set(key, map);
      this.setUpAt.set(key, performance.now());
    } catch (err) {
      this.failedAt.set(key, performance.now());
      if (!answered) this.unanswered.add(key);
      this.logger.warn(`${device.host}: "${name}" segments not set up: ${(err as Error).message}`);
    }
  }
}
