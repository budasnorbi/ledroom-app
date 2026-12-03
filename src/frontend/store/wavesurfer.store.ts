import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import type { SongAudio } from "@backend/nest/features/led/audio-signals";
import { resolveChild, type SongGrid } from "@backend/nest/features/led/region-links";
import type WaveSurfer from "wavesurfer.js";
import type { SectionMark } from "../utils/section-score";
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
  /** Region the player loops over (focus loop, L key); null when no loop runs. */
  loopRegionId: string | null;
  /** Song time (ms) the listener hears right now; set by the player. */
  heardTimeMs: (() => number) | null;
  /** Energy (0..1) per beat of the loaded song, from its audio (null until analysed). */
  songEnergy: { beatMs: number[]; energy: number[]; structure: SongStructure } | null;
  /** Audio signals of the loaded song (audio-signals.ts), for the preview; null until loaded. */
  songAudio: SongAudio | null;
  /** Marking mode: the loaded song's hand-marked sections (shown over the minimap); null when off. */
  sectionMarks: SectionMark[] | null;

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
  setBpm: (bpm: number | null) => void;
  setBeatTimesMs: (beats: number[], bars: number[]) => void;
  setPreviewClock: (clock: WavesurferState["previewClock"]) => void;
  setLivePreview: (on: boolean) => void;
  setLoopRegionId: (id: string | null) => void;
  setHeardTimeMs: (fn: (() => number) | null) => void;
  setSongEnergy: (energy: WavesurferState["songEnergy"]) => void;
  setSongAudio: (audio: SongAudio | null) => void;
  setSectionMarks: (marks: SectionMark[] | null) => void;
  destroy: () => void;
}

/**
 * `regions` with every linked child re-fitted to its parent (same object when
 * nothing changed). A child whose parent isn't there (yet, while loading) is kept.
 */
function withLinks(regions: Record<string, LedRegion>, grid: SongGrid): Record<string, LedRegion> {
  let out = regions;
  for (const r of Object.values(regions)) {
    const parent = r.parentId ? regions[r.parentId] : undefined;
    if (!r.parentId || !parent || parent.parentId) continue;
    const next = resolveChild({ ...r, parentId: r.parentId }, parent, grid);
    if (JSON.stringify(next) === JSON.stringify(r)) continue;
    if (out === regions) out = { ...regions };
    out[r.id] = next;
  }
  return out;
}

export const useWavesurferStore = create<WavesurferState>((set, get) => {
  const grid = (): SongGrid => {
    const { bpm, beatTimesMs, barTimesMs } = get();
    return { bpm, beatTimesMs, firstBarMs: barTimesMs[0] };
  };
  return {
    ws: null,
    regionsPlugin: null,
    selectedRegion: null,
    selectedIds: [],
    ledRegions: {},
    bpm: null,
    beatTimesMs: [],
    barTimesMs: [],
    previewClock: null,
    livePreview: true,
    loopRegionId: null,
    heardTimeMs: null,
    songEnergy: null,
    songAudio: null,
    sectionMarks: null,

    setWs: (ws) => set({ ws }),
    setRegionsPlugin: (regionsPlugin) => set({ regionsPlugin }),
    setSelectedRegion: (selectedRegion) =>
      set({ selectedRegion, selectedIds: selectedRegion ? [selectedRegion.id] : [] }),
    setSelection: (selectedRegion, selectedIds) => set({ selectedRegion, selectedIds }),
    setLedRegion: (region) =>
      set({ ledRegions: withLinks({ ...get().ledRegions, [region.id]: region }, grid()) }),
    setLedRegions: (ledRegions) => set({ ledRegions: withLinks(ledRegions, grid()) }),
    setLivePreview: (livePreview) => set({ livePreview }),
    setLoopRegionId: (loopRegionId) => set({ loopRegionId }),
    setHeardTimeMs: (heardTimeMs) => set({ heardTimeMs }),
    setSongEnergy: (songEnergy) => set({ songEnergy }),
    setSongAudio: (songAudio) => set({ songAudio }),
    setSectionMarks: (sectionMarks) => set({ sectionMarks }),
    setBpm: (bpm) => {
      set({ bpm });
      set({ ledRegions: withLinks(get().ledRegions, grid()) });
    },
    setBeatTimesMs: (beatTimesMs, barTimesMs) => {
      set({ beatTimesMs, barTimesMs });
      set({ ledRegions: withLinks(get().ledRegions, grid()) });
    },
    setPreviewClock: (previewClock) => set({ previewClock }),
    removeLedRegion: (id) => {
      const { [id]: _removed, ...rest } = get().ledRegions;
      set({ ledRegions: rest });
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
        previewClock: null,
        loopRegionId: null,
        heardTimeMs: null,
        songEnergy: null
      });
    }
  };
});
