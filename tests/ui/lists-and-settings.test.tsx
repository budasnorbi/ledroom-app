/** @vitest-environment jsdom */
import { InMemorySetRepository } from "@backend/nest/features/set-builder/set.repository";
import { SetBuilderPage } from "@render/components/set-builder/SetBuilderPage";
import { FoldersForm } from "@render/components/setup/Setup";
import { SongRequestsPage } from "@render/components/song-requests/SongRequestsPage";
import { useSetBuilderStore } from "@render/store/set-builder.store";
import { queryClient, trpc } from "@render/utils/trpc";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, type ReactNode } from "react";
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

/** Waits `ms`, and on a busy computer until every answer is in and drawn. */
const settle = (ms = 80) =>
  act(async () => {
    const pause = (t: number) => new Promise((resolve) => setTimeout(resolve, t));
    await pause(ms);
    for (let i = 0; i < 100 && queryClient.isFetching() + queryClient.isMutating(); i++)
      await pause(30);
    await pause(20);
  });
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
  useSetBuilderStore.setState({
    ...{ activeSetId: friday, previewId: null, anchorId: null },
    library: { search: "", phase: null, scrollTop: 0 }
  });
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
  // the first address shown must be the right one, however long the answer takes
  const slow = { timeout: 5000 };
  await userEvent.click(await screen.findByRole("button", { name: "WiFi 192.168.1.5" }, slow));
  await screen.findByText("http://192.168.1.5:3000", {}, slow);
  await userEvent.click(screen.getByRole("button", { name: "Show" }));
  const dialog = await screen.findByRole("dialog", {}, slow);
  expect(await within(dialog).findByText(/^http:/, {}, slow)).toHaveTextContent(
    "http://192.168.1.5:3000"
  );
}, 15_000); // several clicks through a real page: slow on a busy computer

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

it("the app reopens in the playlist it was closed in", async () => {
  const { default: App } = await import("@render/App");
  const song = (ID: string, Title: string) => ({ ID, Title, Artist: "", ImagePath: null });
  api.appConfigStatus = () => ({
    ...{ rekordbox: true, requests: true, firstLaunch: false, preview: false },
    folders: { rekordboxDir: "C:\\rb" }
  });
  api.getSongsList = () => [song("1", "Alpha"), song("2", "Bravo")];
  api.getPlaylists = () => [{ id: "p", name: "Friday", songIds: ["2"] }];
  localStorage.setItem("ledroom.page", "show");
  await show(<App />);
  await userEvent.click(screen.getByRole("combobox", { name: "Playlist" }));
  await userEvent.click(await screen.findByRole("option", { name: "Friday" }));
  cleanup();
  queryClient.clear();
  await show(<App />);
  expect(screen.getByRole("combobox", { name: "Playlist" })).toHaveTextContent("Friday");
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Bravo"]);
}, 15_000);

it("songs with a doubtful arrangement are a list of their own", async () => {
  const { default: App } = await import("@render/App");
  const song = (ID: string, Title: string) => ({ ID, Title, Artist: "", ImagePath: null });
  api.appConfigStatus = () => ({
    ...{ rekordbox: true, requests: true, firstLaunch: false, preview: false },
    folders: { rekordboxDir: "C:\\rb" }
  });
  api.getSongsList = () => [song("1", "Alpha"), song("2", "Bravo")];
  api.getPlaylists = () => [];
  api.showDoubts = () => ({ "2": ["arrangement at bar 5: the voice comes in"] });
  localStorage.setItem("ledroom.page", "show");
  localStorage.setItem("ledroom.lastSong", JSON.stringify(song("2", "Bravo")));
  await show(<App />);
  await userEvent.click(screen.getByRole("combobox", { name: "Playlist" }));
  await userEvent.click(await screen.findByRole("option", { name: "Check the arrangement (1)" }));
  await settle(300);
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Bravo"]);
}, 15_000);

it("the song list opens at the open song, also far down a big library", async () => {
  const { default: App } = await import("@render/App");
  const songs = Array.from({ length: 400 }, (_, i) => ({
    ...{ ID: `${i + 1}`, Title: `Song ${i + 1}`, Artist: "", ImagePath: null }
  }));
  api.appConfigStatus = () => ({
    ...{ rekordbox: true, requests: true, firstLaunch: false, preview: false },
    folders: { rekordboxDir: "C:\\rb" }
  });
  api.getSongsList = () => songs;
  api.getPlaylists = () => [];
  localStorage.setItem("ledroom.page", "show");
  localStorage.setItem("ledroom.lastSong", JSON.stringify(songs[299])); // the app starts with it
  await show(<App />);
  const search = screen.getByRole("combobox", { name: "Search songs or artists" });
  fireEvent.scroll(screen.getByRole("listbox", { name: "Songs" })); // jsdom sends none itself
  await settle(300);
  expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Song 300");
  expect(screen.getByRole("option", { name: "Song 299" })).toBeInTheDocument();
  await userEvent.type(search, "song 40"); // a search: its matches from the first one
  await settle(400);
  expect(screen.getAllByRole("option")[0]).toHaveTextContent("Song 40");
  await userEvent.keyboard("{ArrowDown}{Enter}"); // the second match
  await settle(300);
  expect(screen.getByTestId("song-title")).toHaveTextContent("Song 140");
}, 15_000);

it("an edit made in rekordbox shows although a track was removed here at that moment", async () => {
  sets.saveTracks(friday, ["1", "2", "3"]);
  await show(<SetBuilderPage />);
  sets.saveTracks(friday, ["3", "2", "1", "5"]); // the sync took over the playlist's edit
  setsVersion = 1;
  // the answer that says so and the click are drawn together
  queryClient.setQueryData(
    trpc.setsSyncStatus.queryKey(),
    api.setsSyncStatus({} as never) as never
  );
  fireEvent.click(within(setList()).getAllByRole("button", { name: "Remove from set" })[0]);
  await settle();
  expect(titles(setList())).toEqual(["Track 3", "Track 2", "Track 1", "Track 5"]);
});

it("a track refused after an edit in rekordbox goes in at the picked place when added again", async () => {
  sets.saveTracks(friday, ["1", "2", "3"]);
  await show(<SetBuilderPage />);
  await userEvent.click(within(setList()).getByText("Track 1"));
  sets.saveTracks(friday, ["1", "3", "2"]);
  setsVersion = 1;
  const add = () => userEvent.dblClick(within(libraryList()).getByText("Track 5"));
  await add();
  await settle();
  expect(sets.get(friday)!.trackIds).toEqual(["1", "3", "2"]);
  await add();
  await settle();
  expect(sets.get(friday)!.trackIds).toEqual(["1", "5", "3", "2"]);
});

it("the picked one of two equal tracks stays the insert point when a track before it goes", async () => {
  sets.saveTracks(friday, ["1", "2", "3", "1", "4"]);
  await show(<SetBuilderPage />);
  await userEvent.click(within(setList()).getAllByText("Track 1")[1]);
  await userEvent.click(within(setList()).getAllByRole("button", { name: "Remove from set" })[1]);
  await settle();
  await userEvent.dblClick(within(libraryList()).getByText("Track 5"));
  await settle();
  expect(sets.get(friday)!.trackIds).toEqual(["1", "3", "1", "5", "4"]);
});

it("a dragged track is the one moved, also when rekordbox's edit shifted its row", async () => {
  sets.saveTracks(friday, ["1", "2", "3"]);
  await show(<SetBuilderPage />);
  const data: Record<string, string> = {};
  const dataTransfer = {
    setData: (t: string, v: string) => (data[t] = v),
    getData: (t: string) => data[t],
    get types() {
      return Object.keys(data);
    }
  };
  const row = (n: number) => within(setList()).getAllByRole("option")[n].parentElement!;
  fireEvent.dragStart(row(1), { dataTransfer }); // Track 2
  sets.saveTracks(friday, ["5", "1", "2", "3"]);
  setsVersion = 1;
  await settle(1300);
  fireEvent.dragOver(row(3), { dataTransfer, clientY: 1 }); // jsdom: every row at 0, so after it
  fireEvent.drop(row(3), { dataTransfer });
  await settle();
  expect(sets.get(friday)!.trackIds).toEqual(["5", "1", "3", "2"]);
});

it("the new rekordbox folder's songs are read also when Settings closed before it was saved", async () => {
  api.appConfigStatus = () => ({ folders: { rekordboxDir: "C:\\rb" } });
  api.appConfigSave = api.appConfigStatus;
  await show(<FoldersForm submitLabel="Save folders" />);
  let asked = 0;
  queryClient.setQueryDefaults(trpc.setsLibrary.queryKey(), { queryFn: () => ++asked });
  await queryClient.fetchQuery({ queryKey: trpc.setsLibrary.queryKey() });
  fireEvent.click(screen.getByRole("button", { name: "Save folders" }));
  cleanup();
  await settle();
  expect(queryClient.getQueryState(trpc.setsLibrary.queryKey())?.isInvalidated).toBe(true);
});

/** The rows scrolled into view while `run` goes on. */
const scrolledRows = async (run: () => Promise<void>) => {
  const rows: (string | undefined)[] = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function () {
    rows.push(/Track \d+/.exec(this.textContent ?? "")?.[0]);
  };
  try {
    await run();
  } finally {
    Element.prototype.scrollIntoView = original;
  }
  return rows;
};

it("the set scrolls to a track just added, and to one picked outside of it", async () => {
  await show(<SetBuilderPage />);
  const added = await scrolledRows(async () => {
    await userEvent.dblClick(within(libraryList()).getByText("Track 5"));
    await settle();
  });
  expect(added.at(-1)).toBe("Track 5");
  // as a click in the energy flow does
  const picked = await scrolledRows(() =>
    act(async () => useSetBuilderStore.getState().setPreview("2"))
  );
  expect(picked).toEqual(["Track 2"]);
  // a removed track moves nothing
  const removed = await scrolledRows(async () => {
    await userEvent.click(within(setList()).getAllByRole("button", { name: "Remove from set" })[0]);
    await settle();
  });
  expect(removed).toEqual([]);
});

it("back on the Set Builder the search, the list's place and the picked track are as left", async () => {
  sets.saveTracks(friday, ["1", "2", "3"]);
  await show(
    <StrictMode>
      <SetBuilderPage />
    </StrictMode>
  );
  await userEvent.click(within(setList()).getByText("Track 3"));
  await userEvent.type(screen.getByRole("textbox", { name: "Search library" }), "track");
  await settle(200);
  libraryList().scrollTop = 120;
  cleanup(); // another page
  const rows = await scrolledRows(() =>
    show(
      <StrictMode>
        <SetBuilderPage />
      </StrictMode>
    )
  );
  expect(screen.getByRole("textbox", { name: "Search library" })).toHaveValue("track");
  expect(libraryList().scrollTop).toBe(120);
  expect(rows).toContain("Track 3");
  // another search still starts at the top
  await userEvent.type(screen.getByRole("textbox", { name: "Search library" }), " 1");
  await settle(200);
  expect(libraryList().scrollTop).toBe(0);
});

it("a click in the song box starts a new search, one without a match says so", async () => {
  const { default: App } = await import("@render/App");
  const song = (ID: string, Title: string) => ({ ID, Title, Artist: "", ImagePath: null });
  api.appConfigStatus = () => ({
    ...{ rekordbox: true, requests: true, firstLaunch: false, preview: false },
    folders: { rekordboxDir: "C:\\rb" }
  });
  api.getSongsList = () => [song("1", "Alpha"), song("2", "Bravo")];
  api.getPlaylists = () => [];
  localStorage.setItem("ledroom.page", "show");
  localStorage.setItem("ledroom.lastSong", JSON.stringify(song("1", "Alpha")));
  await show(<App />);
  // the buttons beside the title wrap before they squeeze it away
  expect(screen.getByTestId("song-title").closest(".flex-wrap")).not.toBeNull();
  const user = userEvent.setup(); // brings a clipboard
  await user.click(screen.getByRole("button", { name: "Copy song ID 1" }));
  expect(await navigator.clipboard.readText()).toBe("1");
  const search = screen.getByRole("combobox", { name: "Search songs or artists" });
  await userEvent.click(search);
  await userEvent.keyboard("bravo");
  await settle(400);
  expect(search).toHaveValue("bravo");
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Bravo"]);
  await userEvent.click(search); // open: the click only places the caret
  await userEvent.keyboard("x");
  await settle(400);
  expect(search).toHaveValue("bravox");
  expect(screen.getByText("No song found.")).toBeInTheDocument();
}, 15_000);

it("the song box is empty once the open song is gone from rekordbox, and follows the next one", async () => {
  const { default: App } = await import("@render/App");
  const song = (ID: string, Title: string) => ({ ID, Title, Artist: "", ImagePath: null });
  api.appConfigStatus = () => ({
    ...{ rekordbox: true, requests: true, firstLaunch: false, preview: false },
    folders: { rekordboxDir: "C:\\rb" }
  });
  api.getSongsList = () => [song("1", "Alpha"), song("2", "Bravo")];
  api.getPlaylists = () => [];
  localStorage.setItem("ledroom.page", "show");
  localStorage.setItem("ledroom.lastSong", JSON.stringify(song("9", "Gone")));
  await show(<App />);
  const search = screen.getByRole("combobox", { name: "Search songs or artists" });
  expect(search).toHaveValue("");
  await userEvent.click(search);
  await settle(300);
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Alpha", "Bravo"]);
}, 15_000);

it("Settings cover the open page, whose keys rest, and Escape or a tab goes back", async () => {
  const { default: App } = await import("@render/App");
  const song = (ID: string, Title: string) => ({ ID, Title, Artist: "", ImagePath: null });
  api.appConfigStatus = () => ({
    ...{ rekordbox: true, requests: true, firstLaunch: false, preview: false },
    folders: { rekordboxDir: "C:\\rb" }
  });
  api.getSongsList = () => [song("1", "Alpha"), song("2", "Bravo")];
  api.getPlaylists = () => [];
  localStorage.setItem("ledroom.page", "show");
  localStorage.removeItem("ledroom.lastSong");
  await show(<App />);
  await userEvent.click(screen.getByRole("option", { name: /Alpha/ }));
  const list = screen.getByRole("option", { name: /Alpha/ });
  const gear = screen.getByRole("button", { name: "Settings" });
  const page = () => document.querySelector("[data-settings-page]");

  await userEvent.click(gear);
  expect(page()).toHaveTextContent("Theme");
  expect(list).toBeInTheDocument(); // still loaded behind: music and lights go on
  expect(list.closest("[inert]")).not.toBeNull();
  await userEvent.keyboard("{ArrowDown}");
  expect(screen.getByTestId("song-title")).toHaveTextContent("Alpha");

  await userEvent.click(screen.getByRole("button", { name: "Plugins" }));
  expect(page()).not.toHaveTextContent("Theme");
  await userEvent.keyboard("{Escape}");
  expect(page()).toBeNull();
  expect(gear).toHaveFocus();
  expect(list.closest("[inert]")).toBeNull();

  await userEvent.click(gear);
  await userEvent.click(screen.getByRole("radio", { name: "LED Show" }));
  expect(page()).toBeNull();
}, 15_000);
