/** @vitest-environment jsdom */
import type { LibraryTrack } from "@backend/nest/features/set-builder/set-builder.schemas";
import { PreviewPlayer } from "@render/components/set-builder/PreviewPlayer";
import { useSetBuilderStore } from "@render/store/set-builder.store";
import { queryClient } from "@render/utils/trpc";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "" },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s: string) => Buffer.from(s),
    decryptStringAsync: async (b: Buffer) => ({ result: b.toString(), shouldReEncrypt: false })
  }
}));

const player = vi.hoisted(() => ({ all: [] as { ready: () => void }[] }));
vi.mock("wavesurfer.js", () => ({
  default: {
    create: () => {
      const on: Record<string, ((v: number) => void)[]> = {};
      const p = { ready: () => on.ready.forEach((f) => f(300)) };
      player.all.push(p);
      return {
        on: (e: string, f: (v: number) => void) => ((on[e] ??= []).push(f), () => undefined),
        destroy: () => undefined,
        setVolume: () => undefined,
        setSinkId: async () => undefined,
        setTime: () => undefined,
        pause: () => undefined,
        play: async () => undefined,
        loadBlob: async () => undefined,
        getDuration: () => 300
      };
    }
  }
}));
vi.mock("@render/utils/theme", () => ({
  readThemeColors: () => new Proxy({}, { get: () => "#000" })
}));
globalThis.ResizeObserver ??= class {
  observe = () => undefined;
  unobserve = () => undefined;
  disconnect = () => undefined;
};

const track = {
  id: "t1",
  title: "One",
  artist: "A",
  genre: null,
  bpm: 120,
  key: "8A",
  camelot: "8A",
  energy: 5,
  phases: [],
  lengthS: 300,
  mix: null,
  rating: 0,
  filePath: "x",
  url: "audio:///x",
  imageUrl: null
} as LibraryTrack;

/** 120 BPM downbeats every 2 s, the grid's first beat at `firstMs`. */
const grid = (firstMs: number) => ({
  encoderDelayMs: 0,
  beatGrid: {
    beats: Array.from({ length: 600 }, (_, i) => ({
      offsetMs: firstMs + i * 500,
      beatWithinBar: (i % 4) + 1,
      bpm: 120
    }))
  }
});

const h = vi.hoisted(() => ({ song: null as unknown }));
const api: Record<string, (input: never) => unknown> = {
  setsHotCues: () => [],
  getSong: () => h.song
};
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 60)));

const markerLeft = () => screen.getByTestId("next-marker").firstElementChild!.getAttribute("style");
// jsdom serializes a CSS percentage to 4 decimals
const leftOf = (timeS: number) => `left: ${+((timeS / 300) * 100).toFixed(4)}%;`;
const page = (shown: LibraryTrack) => (
  <QueryClientProvider client={queryClient}>
    <PreviewPlayer track={shown} next={track} />
  </QueryClientProvider>
);

beforeEach(() => {
  vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1])));
  queryClient.clear();
  player.all = [];
  useSetBuilderStore.setState({ outputDeviceId: "", previewRequest: 0 });
  window.electron = {
    sendTrpcEvent: async ({ procedureName, data }: { procedureName: string; data: string }) =>
      structuredClone(api[procedureName]?.(JSON.parse(data) as never) ?? null)
  } as never;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("the NEXT marker re-reads a beat grid corrected in rekordbox", async () => {
  h.song = grid(500); // downbeats at 0.5, 2.5, ...: the mix-out downbeat is 284.5 s
  const { rerender } = render(page(track));
  await settle();
  act(() => player.all.at(-1)!.ready());
  await settle();
  expect(markerLeft()).toBe(leftOf(284.5));

  h.song = grid(1500); // the grid corrected in rekordbox: downbeats at 1.5, 3.5, ...
  rerender(page({ ...track, id: "t2" })); // the DJ listens to another track, then to this one again
  await settle();
  rerender(page(track));
  await settle();
  act(() => player.all.at(-1)!.ready());
  await settle();
  expect(markerLeft()).toBe(leftOf(283.5));
});
