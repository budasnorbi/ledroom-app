import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { resolveChild, type SongGrid } from "@backend/nest/features/led/region-links";
import type { Tempo } from "@backend/nest/features/led/tempo";
import type WaveSurfer from "wavesurfer.js";
import type { SongStructure } from "../utils/song-structure";
import type RegionsPluginDef from "wavesurfer.js/dist/plugins/regions.js";
import type { Region } from "wavesurfer.js/dist/plugins/regions.js";
import { create } from "zustand";

type Regions = InstanceType<typeof RegionsPluginDef>;

interface WavesurferState {
  ws: WaveSurfer | null;
  regionsPlugin: Regions | null;
  selectedRegion: Region | null;
  /**
   * Ids of every selected region (Ctrl / Shift + click add more), the selected
   * one included; the editor shows `selectedRegion`.
   */
  selectedIds: string[];
  /**
   * Persisted region data (device, segment, WLED effect) keyed by wavesurfer region
   * id. Linked children are kept resolved: every change re-fits them to their
   * parent (region-links.ts), so readers never see a stale copy.
   */
  ledRegions: Record<string, LedRegion>;
  /** BPM of the loaded song (beat grid); effect periods are given in its beats. */
  bpm: number | null;
  /** The song's tempo, where it may change (null: `bpm` throughout). */
  tempo: Tempo | null;
  /** Beat-grid times of the loaded song (ms, audio domain), for snapping. */
  beatTimesMs: number[];
  /** Subset of beatTimesMs that start a bar (first beat of a bar). */
  barTimesMs: number[];
  /**
   * Last live preview sent: region and the song time whose frame the device
   * holds. The Stage view draws the same still frame.
   */
  previewClock: { regionId: string; atMs: number } | null;
  /** Send effect edits straight to the device while editing (off = save only). */
  livePreview: boolean;
  /** Show also on the real strips (off = Stage only: nothing is sent to the devices). */
  stripsOn: boolean;
  /** Region the player loops over (focus loop, L key); null when no loop runs. */
  loopRegionId: string | null;
  /** The show is looked through region by region (ShowReview): short ones loop with a lead-in. */
  reviewing: boolean;
  /** Song time (ms) the listener hears right now; set by the player. */
  heardTimeMs: (() => number) | null;
  /** Energy (0..1) per beat of the loaded song, from its audio (null until analysed). */
  songEnergy: { beatMs: number[]; energy: number[]; structure: SongStructure } | null;

  setWs: (ws: WaveSurfer | null) => void;
  setRegionsPlugin: (plugin: Regions | null) => void;
  /** Select one region (or none): the selection becomes just that region. */
  setSelectedRegion: (region: Region | null) => void;
  /** Select several regions; `primary` is the one the editor shows. */
  setSelection: (primary: Region | null, ids: string[]) => void;
  setLedRegion: (region: LedRegion) => void;
  /** Replace all regions at once (undo / redo). */
  setLedRegions: (regions: Record<string, LedRegion>) => void;
  removeLedRegion: (id: string) => void;
  setBpm: (bpm: number | null, tempo?: Tempo | null) => void;
  setBeatTimesMs: (beats: number[], bars: number[]) => void;
  setPreviewClock: (clock: WavesurferState["previewClock"]) => void;
  setLivePreview: (on: boolean) => void;
  setStripsOn: (on: boolean) => void;
  setLoopRegionId: (id: string | null) => void;
  setReviewing: (on: boolean) => void;
  setHeardTimeMs: (fn: (() => number) | null) => void;
  setSongEnergy: (energy: WavesurferState["songEnergy"]) => void;
  destroy: () => void;
}

/**
 * `regions` with every linked child re-fitted to its parent (same object when
 * nothing changed). A child whose parent isn't there (yet, while loading) is kept.
 * `changed`: the only region that did, so only it and its children are looked at.
 */
function withLinks(
  regions: Record<string, LedRegion>,
  grid: SongGrid,
  changed?: string
): Record<string, LedRegion> {
  let out = regions;
  for (const r of Object.values(regions)) {
    if (changed && r.id !== changed && r.parentId !== changed) continue;
    const parent = r.parentId ? regions[r.parentId] : undefined;
    if (!r.parentId || !parent || parent.parentId) continue;
    const next = resolveChild({ ...r, parentId: r.parentId }, parent, grid);
    if (JSON.stringify(next) === JSON.stringify(r)) continue;
    if (out === regions) out = { ...regions };
    out[r.id] = next;
  }
  return out;
}

/** Remembers the top-bar "Show lights" switch (off / app / strip) across restarts. */
export const SHOW_LIGHTS_KEY = "ledroom.showLights";
// globalThis: unit tests import the store under node, which has no localStorage.
const storedShowLights = globalThis.localStorage?.getItem(SHOW_LIGHTS_KEY);

/** The selection without regions that are gone. */
const stillThere = (ids: string[], regions: Record<string, LedRegion>): string[] =>
  ids.every((id) => regions[id]) ? ids : ids.filter((id) => regions[id]);

export const useWavesurferStore = create<WavesurferState>((set, get) => {
  const grid = (): SongGrid => {
    const { bpm, tempo, beatTimesMs, barTimesMs } = get();
    return { bpm, tempo: tempo ?? undefined, beatTimesMs, firstBarMs: barTimesMs[0] };
  };
  return {
    ws: null,
    regionsPlugin: null,
    selectedRegion: null,
    selectedIds: [],
    ledRegions: {},
    bpm: null,
    tempo: null,
    beatTimesMs: [],
    barTimesMs: [],
    previewClock: null,
    livePreview: storedShowLights !== "off",
    stripsOn: storedShowLights !== "off" && storedShowLights !== "app",
    loopRegionId: null,
    reviewing: false,
    heardTimeMs: null,
    songEnergy: null,

    setWs: (ws) => set({ ws }),
    setRegionsPlugin: (regionsPlugin) => set({ regionsPlugin }),
    setSelectedRegion: (selectedRegion) =>
      set({ selectedRegion, selectedIds: selectedRegion ? [selectedRegion.id] : [] }),
    setSelection: (selectedRegion, selectedIds) => set({ selectedRegion, selectedIds }),
    setLedRegion: (region) =>
      set({
        ledRegions: withLinks({ ...get().ledRegions, [region.id]: region }, grid(), region.id)
      }),
    setLedRegions: (ledRegions) =>
      set({
        ledRegions: withLinks(ledRegions, grid()),
        selectedIds: stillThere(get().selectedIds, ledRegions)
      }),
    setLivePreview: (livePreview) => set({ livePreview }),
    setStripsOn: (stripsOn) => set({ stripsOn }),
    setLoopRegionId: (loopRegionId) => set({ loopRegionId }),
    setReviewing: (reviewing) => set({ reviewing }),
    setHeardTimeMs: (heardTimeMs) => set({ heardTimeMs }),
    setSongEnergy: (songEnergy) => set({ songEnergy }),
    setBpm: (bpm, tempo = null) => {
      set({ bpm, tempo });
      set({ ledRegions: withLinks(get().ledRegions, grid()) });
    },
    setBeatTimesMs: (beatTimesMs, barTimesMs) => {
      set({ beatTimesMs, barTimesMs });
      set({ ledRegions: withLinks(get().ledRegions, grid()) });
    },
    setPreviewClock: (previewClock) => set({ previewClock }),
    removeLedRegion: (id) => {
      const { [id]: _removed, ...rest } = get().ledRegions;
      set({ ledRegions: rest, selectedIds: stillThere(get().selectedIds, rest) });
    },

    destroy: () => {
      get().ws?.destroy();
      set({
        ws: null,
        regionsPlugin: null,
        selectedRegion: null,
        selectedIds: [],
        ledRegions: {},
        bpm: null,
        tempo: null,
        previewClock: null,
        loopRegionId: null,
        reviewing: false,
        heardTimeMs: null,
        songEnergy: null
      });
    }
  };
});

const lastRegions = new WeakMap<WaveSurfer, Record<string, LedRegion>>();
useWavesurferStore.subscribe(({ ws, ledRegions }) => {
  if (ws) lastRegions.set(ws, ledRegions);
});

/** The regions of `ws`'s song as they are now, or were when it closed: for saves still waiting. */
export const regionsOf = (ws: WaveSurfer) => lastRegions.get(ws) ?? {};
