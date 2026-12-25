/** @vitest-environment jsdom */
import { InMemorySetRepository } from "@backend/nest/features/set-builder/set.repository";
import { SetBuilderPage } from "@render/components/set-builder/SetBuilderPage";
import { SetupCard } from "@render/components/setup/Setup";
import { SongRequestsPage } from "@render/components/song-requests/SongRequestsPage";
import { useSetBuilderStore } from "@render/store/set-builder.store";
import { queryClient } from "@render/utils/trpc";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** Real pages, query cache and tRPC client, fake backend. */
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
// the App proof only needs the top bar
const none = () => null;
vi.mock("@render/components/LedStageEditor", () => ({ LedStageEditor: none }));
vi.mock("@render/components/DjDecks", () => ({ DjDecks: none }));
vi.mock("@render/components/StripHealth", () => ({ StripHealth: none }));
vi.mock("@render/components/VolumeControl", () => ({ VolumeControl: none }));
vi.mock("@render/components/PreviewModeSwitch", () => ({ PreviewModeSwitch: none }));
globalThis.ResizeObserver ??= class {
  observe = () => undefined;
  unobserve = () => undefined;
  disconnect = () => undefined;
};
Element.prototype.scrollIntoView ??= () => undefined;
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => undefined;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  addEventListener: () => undefined,
  removeEventListener: () => undefined
})) as never;

const track = (id: string) => ({
  ...{ id, title: `Track ${id}`, artist: `Artist ${id}`, genre: null, bpm: 128, key: "8A" },
  ...{ camelot: "8A", energy: 5, phases: [], lengthS: 300, mix: null, rating: 0 },
  ...{ filePath: "x", url: "audio:///x", imageUrl: null }
});
let library: ReturnType<typeof track>[];
let sets: InMemorySetRepository;
let friday: string;
let saturday: string;
let setsVersion: number;
let getDelay: (id: string) => number;
let calls: { name: string; input: unknown }[];
let api: Record<string, (input: never) => unknown>;

const settle = (ms = 80) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const show = async (page: ReactNode) => {
  render(<QueryClientProvider client={queryClient}>{page}</QueryClientProvider>);
  await settle();
};
const libraryList = () => screen.getByRole("listbox", { name: "Library" });
const setList = () => screen.getByRole("listbox", { name: "Set tracks" });
const titles = (list: HTMLElement) =>
  within(list)
    .queryAllByRole("option")
    .map((o) => /Track \d+/.exec(o.textContent ?? "")?.[0]);

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  queryClient.clear();
  localStorage.clear();
  library = ["1", "2", "3", "4", "5"].map(track);
  sets = new InMemorySetRepository();
  friday = sets.create("Friday", 2000).id;
  sets.saveTracks(friday, ["1", "2"]);
  saturday = sets.create("Saturday", 1000).id;
  sets.saveTracks(saturday, ["4", "5"]);
  setsVersion = 0;
  getDelay = () => 2;
  calls = [];
  useSetBuilderStore.setState({ activeSetId: friday, previewId: null, anchorId: null });
  // the backend caches the library until setsRefreshLibrary, like SetBuilderService
  let cached = library;
  api = {
    setsLibrary: () => cached,
    setsRefreshLibrary: () => (cached = library),
    setsList: () => sets.list(),
    setsGet: ({ id }: { id: string }) => sets.get(id),
    setsSyncStatus: () => ({ state: "synced", error: null, skipped: 0, setsVersion }),
    navidromeSyncStatus: () => ({ state: "off", error: null, skipped: 0, servers: 0 }),
    navidromeServers: () => [],
    navidromeSaveServers: () => [],
    setsSaveTracks: ({ id, trackIds }: { id: string; trackIds: string[] }) =>
      sets.saveTracks(id, trackIds),
    setsHotCues: () => []
  };
  window.electron = {
    sendTrpcEvent: async ({ procedureName, data }: { procedureName: string; data: string }) => {
      const input = JSON.parse(data);
      calls.push({ name: procedureName, input });
      await new Promise((r) => setTimeout(r, procedureName === "setsGet" ? getDelay(input.id) : 2));
      return structuredClone(api[procedureName]?.(input as never) ?? null);
    }
  } as never;
});
afterEach(cleanup);

it("a set still loading takes no track, so its own ones are kept", async () => {
  await show(<SetBuilderPage />);
  getDelay = () => 400; // the main process is busy
  await userEvent.click(screen.getByRole("combobox", { name: "Set" }));
  await userEvent.click(await screen.findByRole("option", { name: /Saturday/ }));
  await userEvent.dblClick(within(libraryList()).getByText("Track 3"));
  await settle(600);
  expect(sets.get(saturday)!.trackIds).toEqual(["4", "5"]);
  await userEvent.dblClick(within(libraryList()).getByText("Track 3"));
  await settle();
  expect(sets.get(saturday)!.trackIds).toEqual(["4", "5", "3"]);
});

it("a track new in rekordbox and put in the set's playlist there shows in the set", async () => {
  await show(<SetBuilderPage />);
  library = [...library, track("6")];
  sets.saveTracks(friday, ["1", "2", "6"]); // the sync took the playlist edit into the set
  setsVersion = 1;
  await settle(1300);
  expect(screen.getByRole("combobox", { name: "Set" })).toHaveTextContent("Friday (3)");
  expect(titles(setList())).toEqual(["Track 1", "Track 2", "Track 6"]);
});

it("Enter on a row's own Add button adds that row's track", async () => {
  await show(<SetBuilderPage />);
  await userEvent.click(within(libraryList()).getByText("Track 3"));
  const row = within(libraryList()).getByText("Track 5").closest<HTMLElement>("[role=option]")!;
  within(row).getByRole("button", { name: "Add to set" }).focus();
  await userEvent.keyboard("{Enter}");
  await settle();
  expect(sets.get(friday)!.trackIds).toEqual(["1", "2", "5"]);
});

it("arrow down gets past a track that is in the set twice", async () => {
  sets.saveTracks(friday, ["1", "2", "3", "1", "4"]); // made in rekordbox
  await show(<SetBuilderPage />);
  await userEvent.click(within(setList()).getAllByText("Track 1")[0]);
  setList().focus();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
  expect(useSetBuilderStore.getState().previewId).toBe("4");
});

it("saving Navidrome servers on the setup card doesn't submit the rekordbox folder", async () => {
  api.appConfigStatus = () => ({
    ...{ rekordbox: false, requests: false, firstLaunch: false, preview: false },
    folders: { rekordboxDir: "C:\\rb" }
  });
  api.appConfigSave = () => {
    throw new Error("No rekordbox library in C:\\rb");
  };
  await show(<SetupCard tab="sets" />);
  await userEvent.click(screen.getByRole("button", { name: "Navidrome" }));
  await settle();
  await userEvent.click(screen.getByRole("button", { name: "Add server" }));
  await userEvent.type(screen.getByLabelText("Server address"), "https://music.example.com");
  await userEvent.type(screen.getByLabelText("Username"), "dj");
  await userEvent.type(screen.getByLabelText("Password"), "pw");
  await userEvent.click(screen.getByRole("button", { name: "Save and sync" }));
  await settle();
  expect(calls.map((c) => c.name)).toContain("navidromeSaveServers");
  expect(calls.map((c) => c.name)).not.toContain("appConfigSave");
});

it("the full-screen QR code is the one picked on the card", async () => {
  api.songRequestStatus = () => ({
    ...{ running: true, paused: false, error: null, guestPageBuilt: true, lanUrl: null },
    tunnel: { mode: "none", funnelOn: false, publicUrl: null, message: null },
    ytdlp: { path: null, version: null },
    settings: {}
  });
  api.songRequestList = () => ({ outDir: "x", requests: [] });
  // two network cards, the first one a virtual adapter guests can't reach
  api.songRequestQr = ({ ip }: { ip: string | null }) => ({
    url: `http://${ip ?? "172.20.0.1"}:3000`,
    link: "x",
    svg: "<svg></svg>",
    isPublic: false,
    selectedIp: ip,
    options: ["172.20.0.1", "192.168.1.5"].map((x) => ({ label: `WiFi ${x}`, ip: x }))
  });
  await show(<SongRequestsPage />);
  await userEvent.click(screen.getByRole("button", { name: "WiFi 192.168.1.5" }));
  await settle();
  expect(screen.getByText("http://192.168.1.5:3000")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Show" }));
  await settle();
  expect(within(screen.getByRole("dialog")).getByText(/^http:/)).toHaveTextContent(
    "http://192.168.1.5:3000"
  );
});

it("a playlist holding a track twice still lists only what matches the search", async () => {
  const { default: App } = await import("@render/App");
  const song = (ID: string, Title: string) => ({ ID, Title, Artist: "", ImagePath: null });
  api.appConfigStatus = () => ({
    ...{ rekordbox: true, requests: true, firstLaunch: false, preview: false },
    folders: { rekordboxDir: "C:\\rb" }
  });
  api.getSongsList = () => [song("1", "Alpha"), song("2", "Bravo"), song("3", "Charlie")];
  api.getPlaylists = () => [{ id: "p", name: "Friday", songIds: ["1", "2", "1", "3"] }];
  localStorage.setItem("ledroom.page", "show");
  await show(<App />);
  await userEvent.click(screen.getByRole("combobox", { name: "Playlist" }));
  await userEvent.click(await screen.findByRole("option", { name: "Friday" }));
  const search = screen.getByRole("combobox", { name: "Search songs or artists" });
  await userEvent.click(search);
  await settle(300);
  await userEvent.type(search, "charlie");
  await settle(400);
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Charlie"]);
}, 15_000); // the whole app: over 5 s on a busy computer
