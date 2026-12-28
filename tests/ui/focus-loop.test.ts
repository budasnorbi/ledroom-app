/** @vitest-environment jsdom */
import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { focusLoop } from "@render/components/waveform/focus-loop";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { expect, it, vi } from "vitest";

vi.mock("@render/utils/trpc", () => ({
  trpcClient: { ledSetLoop: { mutate: async () => undefined } }
}));

it("repeats the region without the page's frames too (window minimised)", () => {
  vi.useFakeTimers();
  let time = 4;
  const ws = {
    on: () => undefined, // no timeupdate
    getWidth: () => 0,
    getDuration: () => 60,
    getCurrentTime: () => time,
    setTime: (t: number) => (time = t),
    isPlaying: () => true
  };
  const region = { id: "r", startMs: 4000, endMs: 6000 } as LedRegion;
  useWavesurferStore.getState().setLedRegions({ r: region });
  const loop = focusLoop(ws as never);
  loop.toggleLoop({ id: "r", start: 4, end: 6 } as never);
  time = 5.9;
  vi.advanceTimersByTime(60);
  expect(time).toBe(5.9);
  time = 6.02;
  vi.advanceTimersByTime(60);
  expect(time).toBe(4);
  loop.dispose();
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

it("loops the region the review puts in the store, a short one with the bars before it", () => {
  let time = 0;
  let playing = false;
  const ws = {
    on: () => undefined,
    getWidth: () => 0,
    getDuration: () => 60,
    getCurrentTime: () => time,
    setTime: (t: number) => (time = t),
    isPlaying: () => playing,
    play: async () => void (playing = true)
  };
  const store = useWavesurferStore.getState();
  store.setBeatTimesMs([], [0, 2000, 4000, 6000, 8000, 10_000, 12_000]);
  store.setLedRegions({
    flash: { id: "flash", startMs: 7000, endMs: 8000 } as LedRegion,
    long: { id: "long", startMs: 4000, endMs: 12_000 } as LedRegion
  });
  const loop = focusLoop(ws as never);
  store.setReviewing(true);
  store.setLoopRegionId("flash");
  expect([time, playing]).toEqual([4, true]); // two bars, ending with the flash
  time = 20;
  store.setLoopRegionId("long");
  expect(time).toBe(4); // its own start
  store.setReviewing(false);
  store.setLoopRegionId(null);
  loop.dispose();
});
