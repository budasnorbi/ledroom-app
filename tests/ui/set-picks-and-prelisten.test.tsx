/** @vitest-environment jsdom */
import type { LibraryTrack } from "@backend/nest/features/set-builder/set-builder.schemas";
import { NavidromeSyncService } from "@backend/nest/features/set-builder/navidrome-sync.service";
import { InMemorySetRepository } from "@backend/nest/features/set-builder/set.repository";
import { PreviewPlayer } from "@render/components/set-builder/PreviewPlayer";
import { SetBuilderPage } from "@render/components/set-builder/SetBuilderPage";
import { useSetBuilderStore } from "@render/store/set-builder.store";
import { queryClient } from "@render/utils/trpc";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "" },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s: string) => Buffer.from(s),
    decryptStringAsync: async (b: Buffer) => ({ result: b.toString(), shouldReEncrypt: false })
  }
}));

/** WaveSurfer players in order, each noting the output it was on when play() was called. */
const player = vi.hoisted(() => ({
  all: [] as { ready: () => void; sink: string; playedOn: string[] }[]
}));
vi.mock("wavesurfer.js", () => ({
  default: {
    create: () => {
      const on: Record<string, ((v: number) => void)[]> = {};
      const p = {
        ready: () => on.ready.forEach((f) => f(300)),
        sink: "",
        playedOn: [] as string[]
      };
      player.all.push(p);
      return {
        on: (e: string, f: (v: number) => void) => ((on[e] ??= []).push(f), () => undefined),
        destroy: () => undefined,
        setVolume: () => undefined,
        setSinkId: async (id: string) => {
          await new Promise((r) => setTimeout(r, 5));
          p.sink = id;
        },
        setTime: () => undefined,
        pause: () => undefined,
        play: async () => void p.playedOn.push(p.sink || "default (PA)"),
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
Element.prototype.scrollIntoView ??= () => undefined;

const library = ["1", "2", "3", "4"].map((id) => ({
  ...{ id, title: `Track ${id}`, artist: `Artist ${id}`, genre: null, bpm: 128, key: "8A" },
  ...{ camelot: "8A", energy: 5, phases: [], lengthS: 300, mix: null, rating: 0 },
  ...{ filePath: "x", url: "audio:///x", imageUrl: null }
})) as LibraryTrack[];
let sets: InMemorySetRepository;
let friday: string;
const api: Record<string, (input: never) => unknown> = {
  setsLibrary: () => library,
  setsList: () => sets.list(),
  setsGet: ({ id }: { id: string }) => sets.get(id),
  setsSyncStatus: () => ({ state: "synced", error: null, skipped: 0, setsVersion: 0 }),
  navidromeSyncStatus: () => ({ state: "off", error: null, skipped: 0, servers: 0 }),
  setsSaveTracks: ({ id, trackIds }: { id: string; trackIds: string[] }) =>
    sets.saveTracks(id, trackIds),
  setsHotCues: () => []
};
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 60)));

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1])));
  queryClient.clear();
  player.all = [];
  sets = new InMemorySetRepository();
  friday = sets.create("Friday").id;
  useSetBuilderStore.setState({
    activeSetId: friday,
    outputDeviceId: "",
    previewId: null,
    previewRequest: 0,
    anchorId: null
  });
  window.electron = {
    sendTrpcEvent: async ({ procedureName, data }: { procedureName: string; data: string }) =>
      structuredClone(api[procedureName]?.(JSON.parse(data) as never) ?? null)
  } as never;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("going back to a track before the next one loaded never plays on the default output", async () => {
  useSetBuilderStore.setState({ outputDeviceId: "headphones" });
  const view = (i: number) => (
    <QueryClientProvider client={queryClient}>
      <PreviewPlayer track={library[i]} />
    </QueryClientProvider>
  );
  const page = render(view(0));
  await settle();
  act(() => player.all.at(-1)!.ready());
  await settle();
  expect(player.all.at(-1)!.playedOn).toEqual(["headphones"]);

  page.rerender(view(1)); // ↓, its file still loading (or missing)
  await settle();
  page.rerender(view(0)); // ↑
  await settle();
  act(() => player.all.at(-1)!.ready());
  await settle();
  expect(player.all.at(-1)!.playedOn).toEqual(["headphones"]);
});

it("a new track goes in after the picked row of a track that is in the set twice", async () => {
  sets.saveTracks(friday, ["1", "2", "1", "3"]);
  render(
    <QueryClientProvider client={queryClient}>
      <SetBuilderPage />
    </QueryClientProvider>
  );
  await settle();
  const setList = screen.getByRole("listbox", { name: "Set tracks" });
  await userEvent.click(within(setList).getAllByText("Track 1")[1]);
  await settle();
  await userEvent.dblClick(
    within(screen.getByRole("listbox", { name: "Library" })).getByText("Track 4")
  );
  await settle();
  expect(sets.get(friday)!.trackIds).toEqual(["1", "2", "1", "4", "3"]);
});

it("Navidrome is off after its last server was removed during a sync", async () => {
  sets.saveTracks(friday, ["1"]);
  let answer = () => undefined as void;
  vi.stubGlobal("fetch", async () => {
    await new Promise<void>((r) => (answer = r));
    return new Response("", { status: 500 });
  });
  const store = {
    getAppData: (key: string) => (key === "plugins" ? null : { servers: [] }),
    saveAppData: () => undefined
  };
  const service = new NavidromeSyncService(
    { getLibrary: async () => [] } as never,
    sets,
    store as never
  );
  await service.saveServers([{ url: "http://nas:4533", username: "dj", password: "x" }]);
  await settle();
  expect(service.getStatus().state).toBe("syncing");
  await service.saveServers([]);
  expect(service.getStatus().state).toBe("off");
  answer();
  await settle();
  expect(service.getStatus().state).toBe("off");
});
