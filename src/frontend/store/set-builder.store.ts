import type { Phase, Scenario } from "@backend/nest/features/set-builder/set-builder.schemas";
import { create } from "zustand";
import { isTrackSort, type TrackSort } from "../utils/track-sort";

/** The set builder's choices, kept per user in this browser profile. */
const PREFS_KEY = "ledroom.setBuilder";
/**
 * Version of the stored prefs. 2: the library is sorted by key unless the user
 * picks another order (prefs saved before keep their choice, except the old
 * default library order, which becomes key).
 */
const PREFS_VERSION = 2;

export interface SetBuilderPrefs {
  activeSetId: string | null;
  criteria: { bpm: boolean; key: boolean; energy: boolean };
  bpmTolerancePct: number;
  scenario: Scenario;
  rampTargetBpm: number;
  rampStepBpm: number;
  /** Audio output of the preview player ("" = system default). */
  outputDeviceId: string;
  volume: number;
  librarySort: TrackSort;
  recommendSort: TrackSort;
  /** Phase playlists the recommendations come from (empty: any). */
  recommendPhases: Phase[];
  /** Camelot keys the library is filtered to (empty: any key). */
  libraryKeys: string[];
  /** The key filter also lets the picked keys' mixable neighbours through. */
  libraryKeysCompatible: boolean;
  /** ... and the keys an energy move away (±2, ±7, diagonal). */
  libraryKeysEnergy: boolean;
  /** The "Next track" recommendations column (off: not shown, not computed). */
  showRecommendations: boolean;
}

const DEFAULTS: SetBuilderPrefs = {
  activeSetId: null,
  criteria: { bpm: true, key: true, energy: true },
  bpmTolerancePct: 4,
  scenario: "normal",
  rampTargetBpm: 130,
  rampStepBpm: 2,
  outputDeviceId: "",
  volume: 0.8,
  librarySort: { by: "key", desc: false },
  recommendSort: { by: "default", desc: false },
  recommendPhases: [],
  libraryKeys: [],
  libraryKeysCompatible: false,
  libraryKeysEnergy: false,
  showRecommendations: true
};

const readPrefs = (): SetBuilderPrefs => {
  try {
    const stored = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null");
    if (stored && typeof stored === "object") {
      const prefs: SetBuilderPrefs = {
        ...DEFAULTS,
        ...stored,
        criteria: { ...DEFAULTS.criteria, ...stored.criteria }
      };
      // a sort this version doesn't have (by title) falls back to the default
      if (!isTrackSort(prefs.librarySort)) prefs.librarySort = DEFAULTS.librarySort;
      if (!isTrackSort(prefs.recommendSort)) prefs.recommendSort = DEFAULTS.recommendSort;
      // saved before key was the default: the old default order becomes key once
      if ((stored.v ?? 1) < 2 && prefs.librarySort.by === "default") {
        prefs.librarySort = DEFAULTS.librarySort;
      }
      return prefs;
    }
  } catch {
    // unreadable: the defaults
  }
  return DEFAULTS;
};

interface SetBuilderState extends SetBuilderPrefs {
  /** The track in the preview player. */
  previewId: string | null;
  /**
   * Counts preview requests: a click on the track already in the player is a new
   * request too, so it starts again from hot cue B instead of being ignored.
   */
  previewRequest: number;
  /**
   * The set track picked in the set list: recommendations follow it and new tracks
   * go in right after it. Null (or not in the set): the set's last track.
   */
  anchorId: string | null;
  /** Whether the preview player is playing (the energy curve pulses with it). */
  previewPlaying: boolean;
  set: (patch: Partial<SetBuilderPrefs>) => void;
  setPreview: (id: string | null) => void;
  setAnchor: (id: string | null) => void;
  setPreviewPlaying: (playing: boolean) => void;
}

export const useSetBuilderStore = create<SetBuilderState>((set, get) => ({
  ...readPrefs(),
  previewId: null,
  previewRequest: 0,
  anchorId: null,
  previewPlaying: false,
  set: (patch) => {
    set(patch);
    const s = get();
    const prefs: SetBuilderPrefs = {
      activeSetId: s.activeSetId,
      criteria: s.criteria,
      bpmTolerancePct: s.bpmTolerancePct,
      scenario: s.scenario,
      rampTargetBpm: s.rampTargetBpm,
      rampStepBpm: s.rampStepBpm,
      outputDeviceId: s.outputDeviceId,
      volume: s.volume,
      librarySort: s.librarySort,
      recommendSort: s.recommendSort,
      recommendPhases: s.recommendPhases,
      libraryKeys: s.libraryKeys,
      libraryKeysCompatible: s.libraryKeysCompatible,
      libraryKeysEnergy: s.libraryKeysEnergy,
      showRecommendations: s.showRecommendations
    };
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, v: PREFS_VERSION }));
    } catch {
      // not kept: applies until the app restarts
    }
  },
  setPreview: (previewId) => set((s) => ({ previewId, previewRequest: s.previewRequest + 1 })),
  setAnchor: (anchorId) => set({ anchorId }),
  setPreviewPlaying: (previewPlaying) => set({ previewPlaying })
}));
