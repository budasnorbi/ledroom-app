import { alignToBars } from "@backend/nest/features/led/automation";
import type { Automation, Region as LedRegion } from "@backend/nest/features/led/led.types";
import type { EffectControlsInfo } from "@backend/nest/features/show-director/show-plan";
import { previewAnchor } from "../components/RegionEditor";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { generatedColors, lookPeriod, stemDigits, withSongColorsOnly } from "./show-generator";
import type { SectionKind } from "./song-structure";
import { queryClient, trpc, trpcClient } from "./trpc";
import { cachedSongStructure } from "./use-song-structure";
import { effectWithDefaults, parseEffectControls } from "./wled-fxdata";
import { isClockEffect } from "./wled-timing";

/** Beats summarized per energy value for the AI (8 bars). */
const PART_BEATS = 32;

/**
 * The beat-synced effects of the device with the settings the show director may
 * set: sliders other than speed, checkboxes other than the palette one (a song
 * keeps to its two colors).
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

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/**
 * AI enhance: asks the local LLM for a new look of one region (effect, its
 * settings and curves, speed) from the music under it and its neighbours, and
 * applies it (one undo step). The region's timing and main color stay; its other
 * colors become black. Resolves to
 * the model's short reasoning; rejects with a message for the user.
 */
export async function enhanceRegion(clickedId: string, songId: string): Promise<string> {
  const store = useWavesurferStore.getState();
  // a linked copy's look is its original's: the original gets the new look (its copies follow)
  const regionId = store.ledRegions[clickedId]?.parentId ?? clickedId;
  const region = store.ledRegions[regionId];
  const song = queryClient.getQueryData(trpc.getSong.queryKey({ ID: songId }));
  const structure = cachedSongStructure(songId);
  if (!region || !song || !structure) throw new Error("The song is still loading.");
  if (
    !(await queryClient.fetchQuery(
      trpc.showDirectorAvailable.queryOptions(undefined, { staleTime: 0 })
    ))
  )
    throw new Error("The local AI is offline.");
  const catalog = await queryClient.fetchQuery(
    trpc.wledGetCatalog.queryOptions({ deviceId: region.deviceId }, { staleTime: Infinity })
  );

  // the music under the region: its beats' kind (most of them), energy and bass
  const beatMs = song.beatGrid.beats.map((b) => b.offsetMs - song.encoderDelayMs);
  const beats = beatMs.flatMap((t, i) =>
    t >= region.startMs && t < region.endMs && i < structure.kind.length ? [i] : []
  );
  if (!beats.length) throw new Error("No beats under this region.");
  const counts = new Map<SectionKind, number>();
  for (const b of beats) counts.set(structure.kind[b], (counts.get(structure.kind[b]) ?? 0) + 1);
  const kind = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const partEnergy: number[] = [];
  for (let i = 0; i < beats.length; i += PART_BEATS)
    partEnergy.push(mean(beats.slice(i, i + PART_BEATS).map((b) => structure.energy[b])));

  const taste = await queryClient.fetchQuery(trpc.effectTaste.queryOptions()).catch(() => null);
  const banned = new Set(taste?.bans ?? []);

  const sorted = Object.values(store.ledRegions).sort((a, b) => a.startMs - b.startMs);
  const at = sorted.findIndex((r) => r.id === regionId);
  const effectName = (r: LedRegion | undefined) =>
    r ? catalog.effects[r.effect.fx]?.replace(/^Fest /, "") : undefined;

  const result = await trpcClient.enhanceRegion.mutate({
    title: song.Title ?? "",
    lengthS: song.Length ?? 0,
    kind,
    bars: Math.round(beats.length / 4),
    energy: mean(beats.map((b) => structure.energy[b])),
    bass: mean(beats.map((b) => structure.bass[b])),
    partEnergy,
    stems: structure.stems && stemDigits(structure.stems, beats[0], beats[beats.length - 1] + 1),
    current: effectName(region) ?? "",
    before: effectName(sorted[at - 1]),
    after: effectName(sorted[at + 1]),
    // banned effects are not offered
    controls: Object.fromEntries(
      Object.entries(clockControls(catalog.effects, catalog.fxdata)).filter(
        ([name]) => !banned.has(name)
      )
    )
  });
  if (!result) throw new Error("The AI's answer was unusable; nothing changed.");

  // apply to the region as it is now (it may have been edited meanwhile)
  const now = useWavesurferStore.getState();
  const current = now.ledRegions[regionId];
  const fxId = catalog.effects.indexOf(result.look.effect);
  if (!current || fxId < 0) throw new Error("The region or effect is gone.");
  let effect = effectWithDefaults(catalog.fxdata[fxId], fxId, current.effect);
  effect = {
    ...effect,
    ...result.look.params,
    ...result.look.options,
    // the region's main color, the others black
    col: generatedColors(current.effect.col[0]),
    clock: true,
    period: lookPeriod(result.look.effect) / result.speed,
    periodFit: undefined,
    phase: 0
  };
  effect = withSongColorsOnly(effect, result.look.effect, catalog.palettes);
  effect = alignToBars(effect, current.startMs, now.beatTimesMs, now.barTimesMs[0]);
  const lengthMs = current.endMs - current.startMs;
  const automation: Automation = Object.fromEntries(
    result.look.curves.map((c) => [
      c.param,
      c.points.map((p) => ({ t: p.at * lengthMs, v: p.v, bend: p.bend }))
    ])
  );
  const next: LedRegion = {
    ...current,
    effect,
    automation: Object.keys(automation).length ? automation : undefined
  };
  now.setLedRegion(next);
  await trpcClient.ledUpsertRegion.mutate(next);
  // paused with live preview on: the strip shows the new look, like any edit
  if (now.livePreview && !now.ws?.isPlaying()) {
    void trpcClient.wledPreview.mutate({
      deviceId: next.deviceId,
      segId: next.segId,
      effect: next.effect,
      anchor: previewAnchor(next),
      automation: next.automation,
      allStrips: next.allStrips,
      layer: next.layer
    });
  }
  return result.reason;
}
