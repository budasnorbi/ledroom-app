import type WaveSurfer from "wavesurfer.js";
import Regions, { Region } from "wavesurfer.js/dist/plugins/regions";
import { create } from "zustand";

interface WavesurferState {
  ws: WaveSurfer | null;
  regionsPlugin: Regions | null;
  selectedRegion: Region | null;

  setWs: (ws: WaveSurfer | null) => void;
  setRegionsPlugin: (plugin: Regions | null) => void;
  setSelectedRegion: (region: Region | null) => void;
  destroy: () => void;
}

export const useWavesurferStore = create<WavesurferState>((set, get) => ({
  ws: null,
  regionsPlugin: null,
  selectedRegion: null,

  setWs: (ws) => set({ ws }),
  setRegionsPlugin: (regionsPlugin) => set({ regionsPlugin }),
  setSelectedRegion: (selectedRegion) => set({ selectedRegion }),

  destroy: () => {
    get().ws?.destroy();
    set({ ws: null, regionsPlugin: null, selectedRegion: null });
  }
}));
