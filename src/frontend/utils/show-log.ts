import { withEffectName } from "@backend/nest/features/led/effect-names";
import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import {
  PLAN_SPEEDS,
  type EffectControlsInfo,
  type ExampleRegion,
  type PhraseKind,
  type PlanCurveParam,
  type PlanLook,
  type ShowRegion
} from "@backend/nest/features/led/show-example";
import { useEffect } from "react";
import { fetchShowCatalog } from "./show-device";
import { useWavesurferStore } from "../store/wavesurfer.store";
import type { SongStructure } from "./song-structure";
import { queryClient, trpc, trpcClient } from "./trpc";
import { parseEffectControls } from "./wled-fxdata";
import { defaultClockPeriod, isClockEffect } from "./wled-timing";

/**
 * Show log: the regions the DJ made, with the music under each one (section
 * kind, energy, bass), kept per song as training data for a future model
 * that learns the DJ's looks. The open song is logged a few seconds after its
 * regions (or its analysis) last changed.
 */

/** Wait after the last region change before the song is logged (ms). */
const LOG_DELAY_MS = 5000;
/** Most curve points per lane logged (long lanes are thinned out evenly). */
const MAX_CURVE_POINTS = 6;
const CURVE_PARAMS: PlanCurveParam[] = ["bri", "ix", "c1", "c2", "c3"];

/** Section kind per beat, as the show log records it. */
type MarkKind = "intro" | "calm" | "build" | "drop" | "break" | "outro";

/**
 * Label per beat from the detected structure: calm before the first build or
 * drop is the intro, calm after the last drop the outro, and quiet beats inside
 * a drop (`gap`) are breaks.
 */
function labelsFromStructure(s: Pick<SongStructure, "kind" | "gap">): MarkKind[] {
  const first = s.kind.findIndex((k) => k !== "calm");
  const lastDrop = s.kind.lastIndexOf("drop");
  return s.kind.map((k, i) => {
    if (k === "drop") return s.gap[i] ? "break" : "drop";
    if (k === "build") return "build";
    if (first < 0 || i < first) return "intro";
    if (lastDrop >= 0 && i > lastDrop) return "outro";
    return "calm";
  });
}

/** rekordbox's phrase as getSong gives it: 1-based beats of the grid. */
export interface MusicPhrase {
  label: string;
  beat: number;
  endBeat: number;
  fillBeat: number | null;
}

/** The music the show is cut on: beat times, structure and section kind per beat, rekordbox's phrases. */
export interface ShowMusic {
  beatMs: number[];
  structure: Pick<SongStructure, "energy" | "bass">;
  labels: MarkKind[];
  phrases?: MusicPhrase[];
}

type EditorState = ReturnType<typeof useWavesurferStore.getState>;

/** The open song's music, or null while it is still analysed. */
export function currentMusic(
  { songEnergy }: Pick<EditorState, "songEnergy"> = useWavesurferStore.getState()
): ShowMusic | null {
  if (!songEnergy) return null;
  const { beatMs, structure } = songEnergy;
  const beats = Math.min(beatMs.length, structure.kind.length);
  const labels = labelsFromStructure(structure).slice(0, beats);
  return { beatMs: beatMs.slice(0, beats), structure, labels };
}

/** The beat (0..beat count) a region edge at `ms` falls on; the song's end is the beat count. */
export function beatAt(beatMs: number[], ms: number): number {
  const n = beatMs.length;
  if (!n) return 0;
  const last = beatMs[n - 1] - (beatMs[n - 2] ?? beatMs[n - 1] - 500);
  if (ms >= beatMs[n - 1] + last / 2) return n;
  let best = 0;
  for (let i = 1; i < n; i++) if (Math.abs(beatMs[i] - ms) < Math.abs(beatMs[best] - ms)) best = i;
  return best;
}

const mean = (xs: number[], from: number, to: number) => {
  let s = 0;
  for (let i = from; i < to; i++) s += xs[i] ?? 0;
  return to > from ? s / (to - from) : 0;
};

/** The section kind under most of beats [from, to). */
function kindOf(labels: MarkKind[], from: number, to: number): PhraseKind {
  const counts = new Map<MarkKind, number>();
  for (let i = from; i < to && i < labels.length; i++)
    counts.set(labels[i], (counts.get(labels[i]) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "calm";
}

/** Where beats [from, to) sit in rekordbox's phrases: the phrase over most of them, and its fill. */
function phraseOf(
  phrases: MusicPhrase[] | undefined,
  from: number,
  to: number
): Pick<ShowRegion, "phrase" | "phraseBeat" | "fill"> {
  const overlap = (a: number, b: number) => Math.max(0, Math.min(to, b) - Math.max(from, a));
  let best: MusicPhrase | undefined;
  for (const p of phrases ?? []) {
    // phrases count beats from 1, regions from 0
    if (!best || overlap(p.beat - 1, p.endBeat - 1) > overlap(best.beat - 1, best.endBeat - 1))
      best = p;
  }
  if (!best || overlap(best.beat - 1, best.endBeat - 1) === 0) return {};
  const fill = (phrases ?? []).some(
    (p) => p.fillBeat !== null && overlap(p.fillBeat - 1, p.endBeat - 1) > 0
  );
  return { phrase: best.label, phraseBeat: from - (best.beat - 1), fill };
}

/**
 * The beat-synced effects of the device with their logged settings: sliders
 * other than speed, checkboxes other than the palette one (a song keeps to its
 * two colors).
 */
export function clockControls(
  effects: string[],
  fxdata: string[]
): Record<string, EffectControlsInfo> {
  const out: Record<string, EffectControlsInfo> = {};
  effects.forEach((name, id) => {
    if (!isClockEffect(name)) return;
    const c = parseEffectControls(fxdata[id], id);
    out[name] = {
      sliders: c.sliders.flatMap((s) => (s.key === "sx" ? [] : [{ key: s.key, label: s.label }])),
      options: c.options.flatMap((o) => (o.key === "o1" ? [] : [{ key: o.key, label: o.label }]))
    };
  });
  return out;
}

/** The region's effect: its own name counts, the strip may have another effect at its number. */
const effectName = (region: LedRegion, effects: string[]): string | undefined =>
  region.effect.fxName ?? effects[region.effect.fx];

/**
 * A region's look: its effect, the settings the effect has (by `controls`) and
 * its curves; null while it is a plain Solid.
 */
export function regionLook(
  region: LedRegion,
  effects: string[],
  controls: Record<string, EffectControlsInfo>
): PlanLook | null {
  const name = effectName(region, effects);
  if (!name || (name === "Solid" && !region.automation)) return null;
  const c = controls[name];
  const params: PlanLook["params"] = {};
  for (const s of c?.sliders ?? []) params[s.key] = region.effect[s.key];
  const options: PlanLook["options"] = {};
  for (const o of c?.options ?? []) options[o.key] = region.effect[o.key];
  const lengthMs = Math.max(1, region.endMs - region.startMs);
  const curves: PlanLook["curves"] = [];
  for (const param of CURVE_PARAMS) {
    const keys = region.automation?.[param];
    if (!keys || keys.length < 2) continue;
    // long lanes are thinned out evenly, keeping both ends
    const step = (keys.length - 1) / (Math.min(keys.length, MAX_CURVE_POINTS) - 1);
    const picked = Array.from(
      { length: Math.min(keys.length, MAX_CURVE_POINTS) },
      (_, i) => keys[Math.round(i * step)]
    );
    curves.push({
      param,
      points: picked.flatMap((k) =>
        typeof k.v === "number"
          ? [{ at: Math.round((k.t / lengthMs) * 100) / 100, v: k.v, bend: k.bend }]
          : []
      )
    });
  }
  return { effect: name, params, options, curves: curves.filter((x) => x.points.length >= 2) };
}

/** A clock effect's speed against its usual cycle (0.5, 1 or 2, the nearest); else 1. */
export function regionSpeed(region: LedRegion, name: string | undefined): number {
  if (!name || !region.effect.clock || !region.effect.period || !isClockEffect(name)) return 1;
  const ratio = defaultClockPeriod(name) / region.effect.period;
  return PLAN_SPEEDS.reduce((best, s) =>
    Math.abs(Math.log(s / ratio)) < Math.abs(Math.log(best / ratio)) ? s : best
  );
}

/** The base layer's shown regions in time order (upper layers and hidden ones are not logged). */
const baseRegions = (regions: Record<string, LedRegion> | LedRegion[]) =>
  Object.values(regions)
    .filter((r) => !r.layer && !r.hidden)
    .sort((a, b) => a.startMs - b.startMs);

/** The show with the music under each region. */
export function describeShow(
  regions: LedRegion[],
  music: ShowMusic,
  effects: string[],
  controls: Record<string, EffectControlsInfo>
): ShowRegion[] {
  return regions.map((r, index) => {
    const from = beatAt(music.beatMs, r.startMs);
    const to = Math.max(from, beatAt(music.beatMs, r.endMs));
    const { energy, bass } = music.structure;
    return {
      index,
      kind: kindOf(music.labels, from, to),
      startBeat: from,
      beats: to - from,
      energy: mean(energy, from, to),
      bass: mean(bass, from, to),
      ...phraseOf(music.phrases, from, to),
      look: regionLook(r, effects, controls),
      speed: regionSpeed(r, effectName(r, effects))
    };
  });
}

/** The regions the DJ set (not a plain Solid), as logged. */
export function examplesOf(show: ShowRegion[]): ExampleRegion[] {
  return show.flatMap(({ index: _, look, ...rest }) =>
    look && rest.beats > 0 ? [{ ...rest, look }] : []
  );
}

/** Logs the open song's regions with the music under them. */
export async function saveShowExample(
  songId: string,
  state: Pick<EditorState, "songEnergy" | "ledRegions"> = useWavesurferStore.getState()
): Promise<void> {
  const music = currentMusic(state);
  const song = queryClient.getQueryData(trpc.getSong.queryKey({ ID: songId }));
  const regions = baseRegions(state.ledRegions);
  // the store may hold another song's regions while songs switch
  if (!music || !song || regions.some((r) => r.songId !== songId)) return;
  music.phrases = song.phrases?.phrases;
  const catalog = await fetchShowCatalog();
  if (!catalog) return; // no strip on the stage: nothing would have a look, which would drop the song's example
  // a strip without the show's effects can't say their settings: the example logged before stays
  if (regions.some(({ effect: { fxName } }) => fxName && !catalog.effects.includes(fxName))) return;
  const controls = clockControls(catalog.effects, catalog.fxdata);
  const describe = (rs: LedRegion[]) =>
    examplesOf(describeShow(rs, music, catalog.effects, controls));
  // a show the generator made: logged next to the DJ's version, a correction pair
  // a broken generator file must not stop the DJ's own version from being logged
  const generated = await trpcClient.generatedShow.query({ songId }).catch(() => null);
  await trpcClient.saveShowExample.mutate({
    songId,
    title: song.Title ?? "",
    regions: describe(regions),
    ...(generated && {
      generated: {
        at: generated.at,
        // kept with the effect numbers of its day: new firmware may have renumbered them
        regions: describe(
          baseRegions(generated.regions).map((r) => ({
            ...r,
            effect: withEffectName(r.effect, catalog.effects)
          }))
        )
      }
    })
  });
}

/** Logs the open song LOG_DELAY_MS after its regions last changed, and when it is closed. */
export function useShowLog(songId: string | null): void {
  useEffect(() => {
    if (!songId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // the music can be known before the saved regions are read: no empty show is logged then
    let loaded = Object.keys(useWavesurferStore.getState().ledRegions).length > 0;
    const save = (state?: EditorState) => {
      clearTimeout(timer);
      timer = undefined;
      void saveShowExample(songId, state).catch(() => undefined);
    };
    const unsubscribe = useWavesurferStore.subscribe((state, prev) => {
      // the player closes and empties the store before this hook ends: log what it held
      if (prev.ws && !state.ws) {
        if (timer !== undefined) save(prev);
        loaded = false;
        return;
      }
      // the music arrives after the regions while a song is analysed
      if (state.ledRegions === prev.ledRegions && state.songEnergy === prev.songEnergy) return;
      loaded ||= state.ledRegions !== prev.ledRegions;
      if (!loaded) return;
      clearTimeout(timer);
      timer = setTimeout(() => save(), LOG_DELAY_MS);
    });
    return () => {
      unsubscribe();
      if (timer !== undefined) save();
    };
  }, [songId]);
}
