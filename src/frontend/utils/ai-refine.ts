import { alignToBars } from "@backend/nest/features/led/automation";
import type { Automation, Region as LedRegion } from "@backend/nest/features/led/led.types";
import type {
  EffectControlsInfo,
  ExampleRegion,
  PhraseKind,
  PlanCurveParam,
  PlanLook,
  RefineRegion
} from "@backend/nest/features/show-director/show-plan";
import { PLAN_SPEEDS } from "@backend/nest/features/show-director/show-plan";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { clockControls } from "./ai-enhance";
import { learnedTaste } from "./learned-taste";
import { replaceRegions } from "./region-history";
import { labelsFromMarks, labelsFromStructure, type MarkKind } from "./section-score";
import { generatedColors, lookPeriod, stemDigits, withSongColorsOnly } from "./show-generator";
import type { SongStructure } from "./song-structure";
import { queryClient, trpc, trpcClient } from "./trpc";
import { effectWithDefaults } from "./wled-fxdata";
import { isClockEffect } from "./wled-timing";

/**
 * AI refine: the user sets looks (and fixes the cuts) on some regions of a draft
 * show (draft-show.ts), then the local AI redoes the show in their style. It sees
 * the whole show and examples from the user's other songs, and answers a few
 * neighbouring regions per call (new lengths and looks); each answer is applied
 * right away (one undo step each), unless those regions were edited meanwhile.
 */

/** Regions redone per call: few enough to think them through within the server's limit. */
const REDO_PER_CALL = 2;
/** Regions shorter than this (beats) are left as they are (the AI cuts at least this long). */
const MIN_REDO_BEATS = 4;
/** Example regions from other songs per section kind (newest songs first). */
const EXAMPLES_PER_KIND = 6;
/** Most curve points per lane shown to the AI (as many as it may answer). */
const MAX_CURVE_POINTS = 6;
const CURVE_PARAMS: PlanCurveParam[] = ["bri", "ix", "c1", "c2", "c3"];

/** The music the show is cut on: beat times, structure and section kind per beat. */
export interface ShowMusic {
  beatMs: number[];
  structure: Pick<SongStructure, "energy" | "bass" | "stems">;
  labels: MarkKind[];
}

/** The open song's music, or null while it is still analysed. */
export function currentMusic(): ShowMusic | null {
  const { songEnergy, sectionMarks } = useWavesurferStore.getState();
  if (!songEnergy) return null;
  const { beatMs, structure } = songEnergy;
  const beats = Math.min(beatMs.length, structure.kind.length);
  const labels = sectionMarks?.length
    ? labelsFromMarks(sectionMarks, beats)
    : labelsFromStructure(structure).slice(0, beats);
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

/**
 * A region's look as the AI sees it: its effect, the settings the effect has
 * (by `controls`) and its curves; null while it is the draft's plain Solid.
 */
export function regionLook(
  region: LedRegion,
  effects: string[],
  controls: Record<string, EffectControlsInfo>
): PlanLook | null {
  const name = effects[region.effect.fx];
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
  const ratio = lookPeriod(name) / region.effect.period;
  return PLAN_SPEEDS.reduce((best, s) =>
    Math.abs(Math.log(s / ratio)) < Math.abs(Math.log(best / ratio)) ? s : best
  );
}

/** The base layer's regions in time order (upper layers are left to the user). */
const baseRegions = (regions: Record<string, LedRegion>) =>
  Object.values(regions)
    .filter((r) => !r.layer)
    .sort((a, b) => a.startMs - b.startMs);

/** The show as the AI sees it: the base layer's regions with the music under them. */
export function describeShow(
  regions: LedRegion[],
  music: ShowMusic,
  effects: string[],
  controls: Record<string, EffectControlsInfo>
): RefineRegion[] {
  return regions.map((r, index) => {
    const from = beatAt(music.beatMs, r.startMs);
    const to = Math.max(from, beatAt(music.beatMs, r.endMs));
    const { energy, bass, stems } = music.structure;
    return {
      index,
      kind: kindOf(music.labels, from, to),
      startBeat: from,
      beats: to - from,
      energy: mean(energy, from, to),
      bass: mean(bass, from, to),
      ...(stems && to > from ? { stems: stemDigits(stems, from, to) } : {}),
      look: regionLook(r, effects, controls),
      speed: regionSpeed(r, effects[r.effect.fx])
    };
  });
}

/** The regions the user set (not the draft's Solid) as examples for other songs. */
export function examplesOf(show: RefineRegion[]): ExampleRegion[] {
  return show.flatMap(({ kind, beats, energy, bass, look, speed }) =>
    look && beats > 0 ? [{ kind, beats, energy, bass, look, speed }] : []
  );
}

/**
 * Examples from the user's other songs: per section kind the regions of the
 * newest songs, EXAMPLES_PER_KIND at most.
 */
export function pickExamples(
  songs: { songId: string; regions: ExampleRegion[] }[],
  songId: string
): ExampleRegion[] {
  const out: ExampleRegion[] = [];
  const perKind = new Map<PhraseKind, number>();
  for (const song of [...songs].reverse()) {
    if (song.songId === songId) continue;
    for (const r of song.regions) {
      const n = perKind.get(r.kind) ?? 0;
      if (n >= EXAMPLES_PER_KIND) continue;
      perKind.set(r.kind, n + 1);
      out.push(r);
    }
  }
  return out;
}

/** Neighbouring regions (no gap between them) to redo together, REDO_PER_CALL at a time. */
export function redoGroups(show: RefineRegion[]): number[][] {
  const groups: number[][] = [];
  let run: number[] = [];
  const close = () => {
    for (let i = 0; i < run.length; i += REDO_PER_CALL)
      groups.push(run.slice(i, i + REDO_PER_CALL));
    run = [];
  };
  show.forEach((r, i) => {
    if (r.beats < MIN_REDO_BEATS) return close();
    const prev = show[i - 1];
    if (run.length && prev && prev.startBeat + prev.beats !== r.startBeat) close();
    run.push(i);
  });
  close();
  return groups;
}

/** Saves the open song's regions set by hand as an example of the user's taste. */
export async function saveShowExample(songId: string): Promise<void> {
  const music = currentMusic();
  const song = queryClient.getQueryData(trpc.getSong.queryKey({ ID: songId }));
  const regions = baseRegions(useWavesurferStore.getState().ledRegions);
  if (!music || !song || !regions.length) return;
  const catalog = await queryClient.fetchQuery(
    trpc.wledGetCatalog.queryOptions({ deviceId: regions[0].deviceId }, { staleTime: Infinity })
  );
  const controls = clockControls(catalog.effects, catalog.fxdata);
  await trpcClient.saveShowExample.mutate({
    songId,
    title: song.Title ?? "",
    regions: examplesOf(describeShow(regions, music, catalog.effects, controls))
  });
}

/**
 * Runs the refine pass over the open song's base layer. `onProgress` gets the
 * calls done and their count; `cancelled` stops it (another song opened).
 * Resolves to how many groups were applied and skipped, and the AI's last idea.
 */
export async function refineShow(
  songId: string,
  onProgress: (done: number, total: number) => void,
  cancelled: () => boolean
): Promise<{ applied: number; skipped: number; reason: string }> {
  const music = currentMusic();
  const song = queryClient.getQueryData(trpc.getSong.queryKey({ ID: songId }));
  const start = baseRegions(useWavesurferStore.getState().ledRegions);
  if (!music || !song) throw new Error("The song is still loading.");
  if (!start.length) throw new Error("No regions yet: Generate a draft first.");
  if (
    !(await queryClient.fetchQuery(
      trpc.showDirectorAvailable.queryOptions(undefined, { staleTime: 0 })
    ))
  )
    throw new Error("The local AI is offline.");
  const catalog = await queryClient.fetchQuery(
    trpc.wledGetCatalog.queryOptions({ deviceId: start[0].deviceId }, { staleTime: Infinity })
  );
  const taste = await queryClient.fetchQuery(trpc.effectTaste.queryOptions()).catch(() => null);
  const banned = new Set(taste?.bans ?? []);
  const allControls = clockControls(catalog.effects, catalog.fxdata);
  // banned effects are not offered (the user's own regions still show them)
  const controls = Object.fromEntries(
    Object.entries(allControls).filter(([name]) => !banned.has(name))
  );
  const learned = learnedTaste(
    await queryClient.fetchQuery(trpc.editStats.queryOptions()).catch(() => null)
  );

  // what the user set here is an example for other songs from now on
  await saveShowExample(songId).catch(() => undefined);
  const examples = pickExamples(
    await queryClient
      .fetchQuery(trpc.showExamples.queryOptions(undefined, { staleTime: 0 }))
      .catch(() => []),
    songId
  );

  // the groups are fixed up front by region ids; each call sees the show as it is then
  const groups = redoGroups(describeShow(start, music, catalog.effects, allControls)).map((g) =>
    g.map((i) => start[i])
  );
  let applied = 0;
  let skipped = 0;
  let reason = "";
  for (const [done, group] of groups.entries()) {
    onProgress(done, groups.length);
    if (cancelled()) break;
    const now = baseRegions(useWavesurferStore.getState().ledRegions);
    const redo = group.map((r) => now.indexOf(r));
    // regions edited or removed meanwhile (new objects) are the user's: left alone
    if (redo.some((i) => i < 0)) {
      skipped++;
      continue;
    }
    const show = describeShow(now, music, catalog.effects, allControls);
    const answer = await trpcClient.refineShow
      .mutate({
        title: song.Title ?? "",
        lengthS: song.Length ?? 0,
        regions: show,
        redo,
        examples,
        controls,
        favorites: taste?.favorites,
        learned
      })
      .catch(() => null);
    if (cancelled()) break;
    const current = useWavesurferStore.getState().ledRegions;
    if (!answer || group.some((r) => current[r.id] !== r)) {
      skipped++;
      continue;
    }
    const next = { ...current };
    for (const r of group) delete next[r.id];
    for (const r of answerRegions(group, show[redo[0]].startBeat, answer.regions, music, catalog))
      next[r.id] = r;
    replaceRegions(next);
    applied++;
    reason = answer.reason || reason;
  }
  onProgress(groups.length, groups.length);
  return { applied, skipped, reason };
}

/**
 * The answered regions over the span of `group` (from its first region's start
 * to its last one's end): looks applied like AI enhance does, each new region
 * taking the place (strips, colors, label) of the old one it starts in.
 */
function answerRegions(
  group: LedRegion[],
  startBeat: number,
  answered: { beats: number; look: PlanLook; speed: number }[],
  music: ShowMusic,
  catalog: { effects: string[]; fxdata: string[]; palettes: string[] }
): LedRegion[] {
  const { beatTimesMs, barTimesMs } = useWavesurferStore.getState();
  const spanStart = group[0].startMs;
  const spanEnd = group[group.length - 1].endMs;
  const out: LedRegion[] = [];
  let beat = startBeat;
  answered.forEach((a, i) => {
    const startMs = i === 0 ? spanStart : music.beatMs[beat];
    beat += a.beats;
    const endMs = i === answered.length - 1 ? spanEnd : music.beatMs[beat];
    if (startMs === undefined || endMs === undefined || endMs <= startMs) return;
    const base = [...group].reverse().find((r) => r.startMs <= startMs + 1) ?? group[0];
    const fx = catalog.effects.indexOf(a.look.effect);
    if (fx < 0) return;
    let effect = effectWithDefaults(catalog.fxdata[fx], fx, base.effect);
    effect = {
      ...effect,
      ...a.look.params,
      ...a.look.options,
      bri: base.effect.bri ?? 255,
      col: generatedColors(base.effect.col[0])
    };
    if (isClockEffect(a.look.effect))
      effect = {
        ...effect,
        clock: true,
        period: lookPeriod(a.look.effect) / a.speed,
        periodFit: undefined,
        phase: 0
      };
    effect = withSongColorsOnly(effect, a.look.effect, catalog.palettes);
    effect = alignToBars(effect, startMs, beatTimesMs, barTimesMs[0]);
    const lengthMs = endMs - startMs;
    const automation: Automation = Object.fromEntries(
      a.look.curves.map((c) => [
        c.param,
        c.points.map((p) => ({ t: p.at * lengthMs, v: p.v, bend: p.bend }))
      ])
    );
    out.push({
      ...base,
      id: crypto.randomUUID(),
      startMs,
      endMs,
      effect,
      automation: Object.keys(automation).length ? automation : undefined,
      // a new region with a look of its own, not a linked copy
      parentId: undefined
    });
  });
  return out;
}
