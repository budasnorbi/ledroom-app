/** @vitest-environment jsdom */
import { InMemorySetRepository } from "@backend/nest/features/set-builder/set.repository";
import { SetBuilderPage } from "@render/components/set-builder/SetBuilderPage";
import { useSetBuilderStore } from "@render/store/set-builder.store";
import { queryClient } from "@render/utils/trpc";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The real page, query cache and tRPC client against a set store in memory. */
vi.mock("wavesurfer.js", () => ({
  default: {
    create: () => ({
      on: () => () => undefined,
      destroy: () => undefined,
      setVolume: () => undefined,
      setSinkId: async () => undefined,
      loadBlob: async () => undefined,
      getDuration: () => 0
    })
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
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => undefined;

const library = ["1", "2", "3", "4", "5"].map((id) => ({
  ...{ id, title: `Track ${id}`, artist: `Artist ${id}`, genre: null, bpm: 128, key: "8A" },
  ...{ camelot: "8A", energy: 5, phases: [], lengthS: 300, mix: null, rating: 0 },
  ...{ filePath: "x", url: "audio:///x", imageUrl: null }
}));
let sets: InMemorySetRepository;
let friday: string;
let setsVersion = 0;
/** How long the backend takes to say whether rekordbox changed the sets (ms). */
let statusMs = 2;
const api: Record<string, (input: never) => unknown> = {
  setsLibrary: () => library,
  setsList: () => sets.list(),
  setsGet: ({ id }: { id: string }) => sets.get(id),
  setsSyncStatus: () => ({ state: "synced", error: null, skipped: 0, setsVersion }),
  navidromeSyncStatus: () => ({ state: "off", error: null, skipped: 0, servers: 0 }),
  setsCreate: ({ name }: { name: string }) => sets.create(name),
  setsSaveTracks: ({ id, trackIds }: { id: string; trackIds: string[] }) =>
    sets.saveTracks(id, trackIds),
  setsHotCues: () => []
};

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 60)));
const open = async () => {
  const page = render(
    <QueryClientProvider client={queryClient}>
      <SetBuilderPage />
    </QueryClientProvider>
  );
  await settle();
  return page;
};
const add = async (id: string) => {
  const list = screen.getByRole("listbox", { name: /library/i });
  await userEvent.dblClick(within(list).getByText(`Track ${id}`));
  await settle();
};
const pick = async (name: RegExp) => {
  await userEvent.click(screen.getByRole("combobox", { name: "Set" }));
  await userEvent.click(await screen.findByRole("option", { name }));
  await settle();
};

beforeEach(() => {
  // rows are drawn by the list's height
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  queryClient.clear();
  setsVersion = 0;
  statusMs = 2;
  sets = new InMemorySetRepository();
  friday = sets.create("Friday", 2000).id;
  sets.saveTracks(friday, ["1", "2"]);
  sets.create("Saturday", 1000);
  useSetBuilderStore.setState({ activeSetId: friday });
  window.electron = {
    sendTrpcEvent: async ({ procedureName, data }: { procedureName: string; data: string }) => {
      const ms = procedureName === "setsSyncStatus" ? statusMs : 2;
      await new Promise((resolve) => setTimeout(resolve, ms));
      return structuredClone(api[procedureName]?.(JSON.parse(data) as never) ?? null);
    }
  } as never;
});
afterEach(cleanup);

it("keeps an added track after another set or tab was open", async () => {
  const page = await open();
  await add("3");
  await pick(/Saturday/);
  await pick(/Friday/);
  await add("4");
  expect(sets.get(friday)!.trackIds).toEqual(["1", "2", "3", "4"]);
  page.unmount();
  await open();
  await add("5");
  expect(sets.get(friday)!.trackIds).toEqual(["1", "2", "3", "4", "5"]);
});

it("keeps a track added while the backend was busy when the set is opened again meanwhile", async () => {
  await open();
  statusMs = 600;
  await add("3");
  act(() => useSetBuilderStore.setState({ activeSetId: sets.list()[1].id }));
  await settle();
  act(() => useSetBuilderStore.setState({ activeSetId: friday }));
  await settle();
  await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
  statusMs = 2;
  await add("4");
  await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
  expect(sets.get(friday)!.trackIds).toEqual(["1", "2", "3", "4"]);
});

it("stays on a new set, which takes the next track", async () => {
  await open();
  await userEvent.click(screen.getByRole("button", { name: "New set" }));
  await userEvent.type(screen.getByPlaceholderText("Set name"), "Festival{Enter}");
  await settle();
  await add("4");
  expect(sets.get(friday)!.trackIds).toEqual(["1", "2"]);
  const made = sets.list().find((s) => s.name === "Festival")!;
  expect(sets.get(made.id)!.trackIds).toEqual(["4"]);
});

it("tracks added quickly without a set all land in one new set", async () => {
  sets = new InMemorySetRepository();
  useSetBuilderStore.setState({ activeSetId: null });
  await open();
  const plus = screen.getAllByRole("button", { name: "Add to set" });
  await userEvent.dblClick(plus[0]);
  await userEvent.click(plus[1]);
  await settle();
  await settle();
  expect(sets.list()).toHaveLength(1);
  const { trackIds } = sets.get(sets.list()[0].id)!;
  expect(trackIds).toHaveLength(2);
  await add("5"); // the page knows the set's tracks: none is lost with the next one
  expect(sets.get(sets.list()[0].id)!.trackIds).toEqual([...trackIds, "5"]);
});

it("a track added just after rekordbox's edits came in does not undo them", async () => {
  await open();
  sets.saveTracks(friday, ["1", "5"]); // the sync took over the playlist edited in rekordbox
  setsVersion = 1;
  await add("3"); // before the page asked again
  expect(sets.get(friday)!.trackIds).toEqual(["1", "5"]);
  await settle();
  await add("3");
  expect(sets.get(friday)!.trackIds).toEqual(["1", "5", "3"]);
});
