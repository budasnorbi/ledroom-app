import { create } from "zustand";
import { BatchInput, runBatch } from "../utils/show-batch";

interface BatchFailure {
  songId: string;
  error: string;
}

interface BatchState {
  running: boolean;
  total: number;
  done: number;
  /** Songs whose show could not be made, with why. */
  failures: BatchFailure[];
  controller: AbortController | null;
  /** Starts generating shows for the songs (one run at a time). */
  start: (
    input: Omit<BatchInput, "onProgress" | "signal">,
    onSong?: (songId: string) => void
  ) => void;
  /** Stops after the song being generated. */
  stop: () => void;
}

/** The batch run (generating shows for many songs), kept while its dialog is closed. */
export const useBatchStore = create<BatchState>((set, get) => ({
  running: false,
  total: 0,
  done: 0,
  failures: [],
  controller: null,

  start: (input, onSong) => {
    if (get().running) return;
    const controller = new AbortController();
    set({ running: true, total: input.songIds.length, done: 0, failures: [], controller });
    void runBatch({
      ...input,
      signal: controller.signal,
      onProgress: (done, songId, outcome) => {
        set((s) => ({
          done,
          failures: outcome.ok ? s.failures : [...s.failures, { songId, error: outcome.error }]
        }));
        onSong?.(songId);
      }
    }).finally(() => set({ running: false, controller: null }));
  },

  stop: () => get().controller?.abort()
}));
