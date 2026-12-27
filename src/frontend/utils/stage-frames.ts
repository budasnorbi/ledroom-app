import type { Region as LedRegion, WledCatalog } from "@backend/nest/features/led/led.types";
import { useDjStore } from "../store/dj.store";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { paletteLut, type PaletteDef, type PaletteLut, renderFest } from "./fest-render";
import { isClockEffect } from "./wled-timing";
import { effectAt, regionClockAt } from "@backend/nest/features/led/automation";
import { steadyTempo, type Tempo } from "@backend/nest/features/led/tempo";
import {
  canvasPixel,
  mirrorWindow,
  type StripPlace,
  type StripWindow
} from "@backend/nest/features/led/canvas";
import { withEffectName } from "@backend/nest/features/led/effect-names";
import { isAppSegment } from "@backend/nest/features/led/led.constants";
import type { StripVariation } from "@backend/nest/features/led/variation";

/** WLED's Solid effect: one color, drawn here so layers over it blend like on the strip. */
const SOLID_FX = 0;

/** Lookups cached per palette, one for each set of colors; cleared when there are more than this. */
const MAX_CACHED_LUTS = 64;

/** One live LED frame of a device (WLED live view), as pushed by the main process. */
export type Frame = Parameters<Parameters<Window["electron"]["onWledLive"]>[0]>[0];

/**
 * Regions drawn here (Fest effects, Solid) on air at song time `timeMs`:
 * one owner per layer, as the scheduler does, base layer first (higher
 * layers blend over it). Other effects run on the device and come with its frame.
 */
export function festOwners(timeMs: number, regions: Record<string, LedRegion>): LedRegion[] {
  return ownersAt(timeMs, regions).filter((r) => r.effect.clock || r.effect.fx === SOLID_FX);
}

/** The region on air on each layer at song time `timeMs`, base layer first. */
function ownersAt(timeMs: number, regions: Record<string, LedRegion>): LedRegion[] {
  const owners = new Map<number, LedRegion>();
  for (const r of sortedByStart(regions)) {
    // sorted by start: the rest start later
    if (r.startMs > timeMs) break;
    if (!r.hidden && timeMs < r.endMs) owners.set(r.layer ?? 0, r);
  }
  return [...owners.values()].sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0));
}

/**
 * The regions sorted by start, worked out once per regions object: the store
 * replaces the object on every change, and the preview asks every frame.
 */
const sorted = new WeakMap<Record<string, LedRegion>, LedRegion[]>();
function sortedByStart(regions: Record<string, LedRegion>): LedRegion[] {
  let list = sorted.get(regions);
  if (!list) {
    list = Object.values(regions).sort((a, b) => a.startMs - b.startMs);
    sorted.set(regions, list);
  }
  return list;
}

/** Screen blend (WLED blend mode 10), the way layers mix on the strip: `top` over `rgb` from `at`. */
export function screenOver(rgb: Uint8Array, top: Uint8Array, at: number): void {
  for (let i = 0; i < top.length && at + i < rgb.length; i++) {
    const a = rgb[at + i];
    rgb[at + i] = 255 - ((255 - a) * (255 - top[i])) / 255;
  }
}

/**
 * Multiply blend (WLED blend mode 6) at opacity `amount` (0..1), as a darkening
 * layer mixes on the strip: `top` (white = untouched, black = cut) over `rgb` from `at`.
 */
export function multiplyOver(rgb: Uint8Array, top: Uint8Array, at: number, amount: number): void {
  for (let i = 0; i < top.length && at + i < rgb.length; i++) {
    const a = rgb[at + i];
    rgb[at + i] = a + ((a * top[i]) / 255 - a) * amount;
  }
}

/**
 * The live frame as one pixel per LED of the strip: a downsampled frame stretched to
 * `ledCount`, each pixel over the LEDs it stands for. A matrix frame stays as it is.
 */
export function fullStrip(frame: Frame | null, ledCount: number): Uint8Array {
  if (!frame) return new Uint8Array(ledCount * 3);
  const pixels = frame.rgb.length / 3;
  if (frame.height > 1 || pixels >= ledCount) return frame.rgb.slice();
  const rgb = new Uint8Array(ledCount * 3);
  for (let i = 0; i < ledCount; i++) {
    const p = Math.floor((i * pixels) / ledCount) * 3;
    rgb[i * 3] = frame.rgb[p];
    rgb[i * 3 + 1] = frame.rgb[p + 1];
    rgb[i * 3 + 2] = frame.rgb[p + 2];
  }
  return rgb;
}

/** Reverses the order of RGB pixels in place (a mirrored strip). */
function reversePixels(rgb: Uint8Array): void {
  for (let a = 0, b = rgb.length - 3; a < b; a += 3, b -= 3) {
    for (let c = 0; c < 3; c++) {
      const t = rgb[a + c];
      rgb[a + c] = rgb[b + c];
      rgb[b + c] = t;
    }
  }
}

/** Renders Fest segments locally on top of the device's live frame. */
export class LocalFest {
  private lastCycle = new Map<string, number>();
  /** Per palette definition: strips number their own custom palettes alike. */
  private luts = new WeakMap<PaletteDef, Map<string, PaletteLut>>();
  /** A spread region's canvas as drawn last: its segments show windows of the same one. */
  private canvases = new WeakMap<LedRegion, { key: string; rgb: Uint8Array | null }>();

  /**
   * Returns a composed frame, or null when no Fest effect is on air (use the live
   * frame as is). The strip's `variation` and each segment's place in the scene
   * (`placeOf`) are applied like the device does.
   */
  compose(
    deviceId: string,
    catalog: WledCatalog | undefined,
    frame: Frame | null,
    variation?: StripVariation | null,
    placeOf?: (segment: { start: number; stop: number }, group?: string) => StripPlace | null
  ): Frame | null {
    const store = useWavesurferStore.getState();
    if (!catalog || !store.bpm) return null;

    // Same song time the device clock follows: playback, or a running live preview.
    let timeMs: number;
    let regions: LedRegion[];
    let held = false;
    if (!store.livePreview) return null; // show switched off
    if (useDjStore.getState().enabled) return null; // the decks play, not the editor's song
    if (store.ws?.isPlaying()) {
      // what is heard now (smooth, latency-corrected), like the strip shows it
      timeMs = store.heardTimeMs?.() ?? store.ws.getCurrentTime() * 1000;
      regions = festOwners(timeMs, store.ledRegions);
    } else if (store.livePreview && store.previewClock) {
      // Paused preview: the still frame of that moment with every region on air
      // then, so overlapping layers show blended while editing.
      timeMs = store.previewClock.atMs;
      held = true;
      regions = festOwners(timeMs, store.ledRegions);
    } else return null;
    if (regions.length === 0) return null;

    // drawn LED by LED: a long strip's live view comes downsampled (every n-th LED), and
    // a fine pattern drawn into it would come out n times coarser (and segments cut off)
    const rgb = fullStrip(frame, catalog.ledCount);
    const ledCount = rgb.length / 3;
    const tempo = store.tempo ?? steadyTempo(60000 / store.bpm);

    // every region plays on each of the strip's own segments (in its strip group), as on the device
    const own = catalog.segments.filter((sg) => !isAppSegment(sg.name));
    const onAir = ownersAt(timeMs, store.ledRegions);
    /** Segments whose picture below the layers is drawn here, not the live frame's. */
    const drawn = new Set<number>();
    const onSegments = regions.flatMap((r) => own.map((seg) => ({ r, seg })));
    // an effect that runs on the device lies over the base there: only the live frame has it
    const isLocal = ({ effect }: LedRegion) =>
      effect.fx === SOLID_FX ||
      (isClockEffect(catalog.effects[withEffectName(effect, catalog.effects).fx]) &&
        !!effect.period);
    const overlaid = onAir.filter((o) => o.layer && !isLocal(o));
    for (const { r, seg } of onSegments) {
      const place = placeOf?.(seg, r.stripGroup);
      if (place === null) continue; // not in the region's strip group
      if (frame && overlaid.some((o) => placeOf?.(seg, o.stripGroup) !== null)) continue;
      // the effect as this strip numbers it
      const named = withEffectName(r.effect, catalog.effects);
      const name = catalog.effects[named.fx];
      const solid = r.effect.fx === SOLID_FX;
      if (!solid && (!isClockEffect(name) || !r.effect.period)) continue;
      // curves: parameter values and the (integrated) cycle position at this moment
      const tRel = Math.max(0, timeMs - r.startMs);
      const curved = effectAt(named, r.automation, tRel);
      const window = r.spread && !solid ? place?.[r.spread] : undefined;
      const [c0, c1, c2] = curved.col;
      const effect =
        variation?.swapColors && !window
          ? { ...curved, col: [c2, c1, c0] as typeof curved.col }
          : curved;
      const start = Math.min(seg.start, ledCount);
      const stop = Math.min(seg.stop, ledCount);
      const out = solid
        ? solidPixels(effect.col[0], stop - start)
        : this.renderClock(
            r,
            `${deviceId}:${seg.id}`,
            name,
            effect,
            catalog,
            tempo,
            tRel,
            stop - start,
            held,
            window ? 0 : (variation?.offset ?? 0),
            window
          );
      if (out) {
        const bri = effect.bri ?? 255;
        if (!r.layer) drawn.add(seg.id);
        else if (!drawn.has(seg.id)) {
          // the live frame has the layers blended in already: over an effect that runs on
          // the device it stays as it is, over nothing the layers are drawn on black
          const under = onAir.some(
            (o) => (o.layer ?? 0) < r.layer! && placeOf?.(seg, o.stripGroup) !== null
          );
          if (frame && under) continue;
          rgb.fill(0, start * 3, stop * 3);
          drawn.add(seg.id);
        }
        // a canvas window has the direction already; else mirrored, or wired backwards
        if (!window && !!variation?.mirror !== !!place?.flip) reversePixels(out);
        // a darkening layer: its brightness is how strongly it multiplies what is under it
        if (r.layer && r.effect.blend === "darken") {
          multiplyOver(rgb, out, start * 3, bri / 255);
          continue;
        }
        // segment brightness (automatable, audio follow) scales the whole segment, as on the device
        if (bri < 255) {
          for (let i = 0; i < out.length; i++) out[i] = (out[i] * bri) / 255;
        }
        if (r.layer) screenOver(rgb, out, start * 3);
        else rgb.set(out, start * 3);
      }
    }
    const matrix = frame && frame.height > 1;
    return {
      deviceId,
      width: matrix ? frame.width : ledCount,
      height: matrix ? frame.height : 1,
      rgb
    };
  }

  private palette({ pal, col }: LedRegion["effect"], def: PaletteDef | undefined): PaletteLut {
    if (!def) return null;
    let luts = this.luts.get(def);
    // automated colors make new keys every frame: keep the cache small
    if (!luts || luts.size > MAX_CACHED_LUTS) this.luts.set(def, (luts = new Map()));
    const key = `${pal}|${col.join()}`;
    let lut = luts.get(key);
    if (lut === undefined) luts.set(key, (lut = paletteLut(pal, def, col)));
    return lut;
  }

  /**
   * One frame of a region's Fest effect on a segment `len` LEDs long (`track`: its
   * key), at `tRel` ms into the region: the whole effect, or its `window` of the
   * scene canvas.
   */
  private renderClock(
    r: LedRegion,
    track: string,
    name: string,
    effect: LedRegion["effect"],
    catalog: WledCatalog,
    tempo: Tempo,
    tRel: number,
    len: number,
    held: boolean,
    offset: number,
    window?: StripWindow
  ): Uint8Array | null {
    const clock = regionClockAt(r, tempo, tRel);
    const pos = clock.position + offset;
    const cycle = Math.floor(pos);
    // per segment: every one shows the first frame of a cycle
    const key = `${r.id}:${track}`;
    // A held frame is exact, so no forced strobe flash (same rule as the firmware).
    const newCycle = !held && this.lastCycle.get(key) !== cycle;
    this.lastCycle.set(key, cycle);

    const def = catalog.paletteDefs[String(effect.pal)];
    const draw = (total: number) =>
      renderFest({
        name,
        effect,
        len: total,
        cycle,
        frac: pos - cycle,
        palette: this.palette(effect, def),
        newCycle
      });
    if (window) {
      const canvasKey = JSON.stringify([tRel, pos, name, window.total, newCycle, def]);
      let canvas = this.canvases.get(r);
      if (canvas?.key !== canvasKey)
        this.canvases.set(r, (canvas = { key: canvasKey, rgb: draw(window.total) }));
      const shown = clock.mirrored ? mirrorWindow(window) : window;
      return canvas.rgb && windowPixels(canvas.rgb, shown, len);
    }
    const out = draw(len);
    // direction below 0: the effect starts from the other end (the device's segment reverse)
    if (out && clock.mirrored) reversePixels(out);
    return out;
  }
}

/** The pixels a segment `len` LEDs long shows of a drawn canvas. */
function windowPixels(canvas: Uint8Array, window: StripWindow, len: number): Uint8Array {
  const out = new Uint8Array(len * 3);
  for (let i = 0; i < len; i++) {
    const at = canvasPixel(window, len, i) * 3;
    out.set(canvas.subarray(at, at + 3), i * 3);
  }
  return out;
}

/** `len` pixels of one color (WLED's Solid). */
function solidPixels(color: readonly number[], len: number): Uint8Array {
  const out = new Uint8Array(len * 3);
  for (let i = 0; i < len; i++) out.set(color.slice(0, 3), i * 3);
  return out;
}
