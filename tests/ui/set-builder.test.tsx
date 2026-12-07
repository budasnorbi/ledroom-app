/** @vitest-environment jsdom */
import type {
  HotCue,
  LibraryTrack,
  RecommendOptions,
  Recommendation
} from "@backend/nest/features/set-builder/set-builder.schemas";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  recommendInput: null as RecommendOptions | null,
  recommendations: [] as Recommendation[],
  cues: [] as HotCue[],
  /** rekordbox's waveform of the track (null: none, the player decodes the song). */
  waveform: { peaks: [0.2, 0.9, 0.5], durationS: 300 } as {
    peaks: number[];
    durationS: number;
  } | null,
  waveformLoading: false,
  /** rekordbox's song data (beat grid), null: not analysed. */
  song: null as null | {
    encoderDelayMs: number;
    beatGrid: { beats: { offsetMs: number; beatWithinBar: number; bpm: number }[] };
  }
}));

vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    setsRecommend: {
      useQuery: (input: RecommendOptions) => {
        backend.recommendInput = input;
        return { data: backend.recommendations, error: null };
      }
    },
    setsHotCues: {
      useQuery: () => ({ data: backend.cues, isLoading: false })
    },
    getSong: {
      useQuery: () => ({ data: backend.song, isLoading: false })
    },
    setsWaveform: {
      useQuery: () => ({
        data: backend.waveformLoading ? undefined : backend.waveform,
        isLoading: backend.waveformLoading
      })
    }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

// theme colours come from CSS the test DOM doesn't have
vi.mock("@render/utils/theme", () => ({
  readThemeColors: () => new Proxy({}, { get: () => "#000" })
}));

/** A stand-in for WaveSurfer: records seeks and plays, fires "ready" on demand. */
const player = vi.hoisted(() => ({
  instances: [] as {
    handlers: Record<string, ((...a: unknown[]) => void)[]>;
    time: number;
    playing: boolean;
    setTime: ReturnType<typeof vi.fn>;
    play: ReturnType<typeof vi.fn>;
    playPause: ReturnType<typeof vi.fn>;
    emit: (event: string, ...a: unknown[]) => void;
    options: Record<string, unknown>;
    volume: number;
    loadBlob: ReturnType<typeof vi.fn>;
  }[],
  sinks: [] as string[]
}));

vi.mock("wavesurfer.js", () => ({
  default: {
    create: (options: Record<string, unknown>) => {
      const ws = {
        options,
        volume: 1,
        loadBlob: vi.fn(async () => undefined),
        setVolume: vi.fn((v: number) => {
          ws.volume = v;
        }),
        setSinkId: vi.fn(async (id: string) => {
          player.sinks.push(id);
        }),
        handlers: {} as Record<string, ((...a: unknown[]) => void)[]>,
        time: 0,
        playing: false,
        setTime: vi.fn((t: number) => {
          ws.time = t;
        }),
        play: vi.fn(async () => {
          ws.playing = true;
        }),
        playPause: vi.fn(async () => {
          ws.playing = !ws.playing;
        }),
        getDuration: () => 300,
        on: (event: string, fn: (...a: unknown[]) => void) => {
          (ws.handlers[event] ??= []).push(fn);
          return () => undefined;
        },
        emit: (event: string, ...a: unknown[]) => ws.handlers[event]?.forEach((fn) => fn(...a)),
        destroy: vi.fn()
      };
      player.instances.push(ws);
      return ws;
    }
  }
}));

const { SetPanel } = await import("@render/components/set-builder/SetPanel");
const { RecommendPanel } = await import("@render/components/set-builder/RecommendPanel");
const { LibraryPanel } = await import("@render/components/set-builder/LibraryPanel");
const { EnergyCurve } = await import("@render/components/set-builder/EnergyCurve");
const { PreviewPlayer } = await import("@render/components/set-builder/PreviewPlayer");
const { useSetBuilderStore } = await import("@render/store/set-builder.store");
const { SetBuilderSettings } = await import("@render/components/set-builder/SetBuilderSettings");

const track = (id: string, p: Partial<LibraryTrack> = {}): LibraryTrack => ({
  id,
  title: `Track ${id}`,
  artist: `Artist ${id}`,
  genre: "House",
  bpm: 128,
  key: "8A",
  camelot: "8A",
  energy: 7,
  phases: [],
  lengthS: 240,
  mix: null,
  rating: null,
  filePath: `D:\\Music\\${id}.mp3`,
  url: `audio:///${id}`,
  imageUrl: null,
  ...p
});

// Radix (Select, Slider) asks the DOM for what jsdom lacks: pointer capture, scrolling into view, sizes
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => undefined;
Element.prototype.scrollIntoView ??= () => undefined;
globalThis.ResizeObserver ??= class {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
} as unknown as typeof ResizeObserver;

/** Opens a Radix Select by its label and picks an option. */
async function pick(label: string, option: string | RegExp) {
  await userEvent.click(screen.getByRole("combobox", { name: label }));
  await userEvent.click(await screen.findByRole("option", { name: option }));
}

/** The song files the preview reads (fetch of its audio:// URL), by URL. */
const fetched: string[] = [];
globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
  fetched.push(String(url));
  // three bytes of "song" (raw bytes: jsdom's Response would stringify a Blob)
  return new Response(new Uint8Array([1, 2, 3]), {
    status: String(url).includes("missing") ? 404 : 200
  });
}) as typeof fetch;

const startFileDrag = vi.fn();

beforeEach(() => {
  startFileDrag.mockClear();
  window.electron = { startFileDrag } as unknown as Window["electron"];
  localStorage.clear();
  useSetBuilderStore.setState({
    activeSetId: null,
    criteria: { bpm: true, key: true, energy: true },
    bpmTolerancePct: 4,
    scenario: "normal",
    rampTargetBpm: 130,
    rampStepBpm: 2,
    outputDeviceId: "",
    volume: 0.8,
    librarySort: { by: "default", desc: false },
    recommendSort: { by: "default", desc: false },
    recommendPhases: [],
    libraryKeys: [],
    libraryKeysCompatible: false,
    libraryKeysEnergy: false,
    showRecommendations: true,
    previewId: null,
    previewRequest: 0,
    anchorId: null
  });
  backend.recommendInput = null;
  backend.recommendations = [];
  backend.cues = [];
  backend.waveform = { peaks: [0.2, 0.9, 0.5], durationS: 300 };
  backend.waveformLoading = false;
  player.instances = [];
  fetched.length = 0;
  player.sinks = [];
});

describe("SetBuilderSettings", () => {
  it("turns the recommendations off and on, and keeps the choice", async () => {
    render(<SetBuilderSettings />);
    const toggle = screen.getByRole("switch", { name: "Track recommendations" });
    expect(toggle).toHaveAttribute("aria-checked", "true");

    await userEvent.click(toggle);
    expect(useSetBuilderStore.getState().showRecommendations).toBe(false);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(JSON.parse(localStorage.getItem("ledroom.setBuilder")!).showRecommendations).toBe(false);

    await userEvent.click(toggle);
    expect(useSetBuilderStore.getState().showRecommendations).toBe(true);
  });
});

describe("SetPanel", () => {
  const sets = [
    { id: "s1", name: "Friday", createdAt: 1, trackCount: 3 },
    { id: "s2", name: "Saturday", createdAt: 2, trackCount: 0 }
  ];
  const tracks = [track("1"), track("2"), track("3")];
  const props = () => ({
    sets,
    activeSetId: "s1",
    onActivate: vi.fn(),
    onCreate: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    tracks,
    previewId: null,
    onPreview: vi.fn(),
    onMove: vi.fn(),
    onRemove: vi.fn()
  });
  const rows = () =>
    within(screen.getByRole("listbox", { name: "Set tracks" })).getAllByRole("option");

  it("lists the set's tracks in order with their total length", () => {
    render(<SetPanel {...props()} />);
    expect(rows().map((r) => r.textContent)).toEqual([
      expect.stringContaining("Track 1"),
      expect.stringContaining("Track 2"),
      expect.stringContaining("Track 3")
    ]);
    expect(screen.getByText(/^3 tracks · 12:00/)).toBeInTheDocument();
  });

  it("switches sets, creates and renames one", async () => {
    const p = props();
    render(<SetPanel {...p} />);
    expect(screen.getByRole("combobox", { name: "Set" })).toHaveTextContent("Friday (3)");
    await pick("Set", "Saturday (0)");
    expect(p.onActivate).toHaveBeenCalledWith("s2");

    await userEvent.click(screen.getByRole("button", { name: "New set" }));
    await userEvent.type(screen.getByPlaceholderText("Set name"), "Festival{Enter}");
    expect(p.onCreate).toHaveBeenCalledWith("Festival");

    await userEvent.click(screen.getByRole("button", { name: "Rename set" }));
    const input = screen.getByPlaceholderText("Set name");
    expect(input).toHaveValue("Friday");
    await userEvent.clear(input);
    await userEvent.type(input, "Friday main{Enter}");
    expect(p.onRename).toHaveBeenCalledWith("Friday main");
  });

  it("asks before deleting a set", async () => {
    const p = props();
    render(<SetPanel {...p} />);
    await userEvent.click(screen.getByRole("button", { name: "Delete set" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete the set “Friday”?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
    expect(p.onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Delete set" }));
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete set" })
    );
    expect(p.onDelete).toHaveBeenCalledTimes(1);
  });

  it("↑ / ↓ in the focused set list pick the previous / next track", async () => {
    const p = props();
    const { rerender } = render(<SetPanel {...p} previewId="1" />);
    const listbox = screen.getByRole("listbox", { name: "Set tracks" });
    expect(listbox).toHaveAttribute("tabindex", "0");
    expect(listbox).toHaveAttribute("aria-activedescendant", "set-row-1");
    listbox.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(p.onPreview).toHaveBeenLastCalledWith("2");
    rerender(<SetPanel {...p} previewId="2" />);
    await userEvent.keyboard("{ArrowDown}");
    expect(p.onPreview).toHaveBeenLastCalledWith("3");
    rerender(<SetPanel {...p} previewId="3" />);
    await userEvent.keyboard("{ArrowUp}");
    expect(p.onPreview).toHaveBeenLastCalledWith("2");
    await userEvent.keyboard("{Home}");
    expect(p.onPreview).toHaveBeenLastCalledWith("1");
  });

  it("previews on click and removes with ×", async () => {
    const p = props();
    render(<SetPanel {...p} />);
    await userEvent.click(rows()[1]);
    expect(p.onPreview).toHaveBeenCalledWith("2");
    await userEvent.click(within(rows()[2]).getByRole("button", { name: "Remove from set" }));
    expect(p.onRemove).toHaveBeenCalledWith(2);
    expect(p.onPreview).toHaveBeenCalledTimes(1); // the × doesn't also select
  });

  it("reorders by dragging a row onto another", () => {
    const p = props();
    render(<SetPanel {...p} />);
    const data: Record<string, string> = {};
    const dataTransfer = {
      setData: (t: string, v: string) => (data[t] = v),
      getData: (t: string) => data[t],
      get types() {
        return Object.keys(data);
      },
      effectAllowed: ""
    };
    const wrappers = rows().map((r) => r.parentElement!);
    fireEvent.dragStart(wrappers[0], { dataTransfer });
    // lower half of the last row: drop after it
    vi.spyOn(wrappers[2], "getBoundingClientRect").mockReturnValue({
      top: 100,
      height: 40
    } as DOMRect);
    fireEvent.dragOver(wrappers[2], { dataTransfer, clientY: 130 });
    fireEvent.drop(wrappers[2], { dataTransfer });
    expect(p.onMove).toHaveBeenCalledWith(0, 2);
  });

  it("drags one track or the whole set out as files", () => {
    render(<SetPanel {...props()} />);
    fireEvent.dragStart(screen.getByLabelText("Drag the whole set onto a rekordbox playlist"));
    expect(startFileDrag).toHaveBeenLastCalledWith([
      "D:\\Music\\1.mp3",
      "D:\\Music\\2.mp3",
      "D:\\Music\\3.mp3"
    ]);
    fireEvent.dragStart(within(rows()[1]).getByLabelText("Drag to rekordbox"));
    expect(startFileDrag).toHaveBeenLastCalledWith(["D:\\Music\\2.mp3"]);
  });

  it("also gives the mixed length: B to the last hot cue, the whole track without", () => {
    const mixed = [
      track("1", { lengthS: 300, mix: { mixInS: 30, mixOutS: 270 } }), // 4:00
      track("2", { lengthS: 240, mix: { mixInS: 60, mixOutS: 180 } }), // 2:00
      track("3", { lengthS: 120, mix: null }) // 2:00
    ];
    render(<SetPanel {...props()} tracks={mixed} />);
    expect(screen.getByText(/^3 tracks · 11:00/)).toBeInTheDocument();
    expect(screen.getByText("mixed ≈ 8:00")).toBeInTheDocument();
  });

  it("invites to create a set when there is none", () => {
    render(<SetPanel {...props()} sets={[]} activeSetId={null} tracks={[]} />);
    expect(screen.getByText("Create a set with + to start.")).toBeInTheDocument();
  });

  it("marks where new tracks go in: after the picked track, mid-set only", () => {
    const { rerender } = render(<SetPanel {...props()} />);
    expect(screen.queryByTestId("insert-point")).toBeNull();
    rerender(<SetPanel {...props()} insertAfterId="1" />);
    const marker = screen.getByTestId("insert-point");
    expect(marker).toHaveTextContent("new tracks go in here");
    expect(rows()[0].parentElement).toContainElement(marker);
  });
});

describe("RecommendPanel", () => {
  const last = track("last", { title: "Last One" });
  const rec = (id: string, score: number): Recommendation => ({
    track: track(id),
    score,
    reasons: [
      { kind: "key", label: "8A→9A +1", good: true },
      { kind: "energy", label: "E7→E9", good: false }
    ]
  });
  const props = () => ({
    last,
    excludeIds: ["a", "last"],
    previewId: null,
    onPreview: vi.fn(),
    onAdd: vi.fn()
  });

  it("asks for what follows the last track, minus the set's tracks", () => {
    render(<RecommendPanel {...props()} />);
    expect(backend.recommendInput).toMatchObject({
      lastId: "last",
      excludeIds: ["a", "last"],
      nextId: null,
      targetEnergy: null,
      scenario: "normal",
      criteria: { bpm: true, key: true, energy: true },
      rampTargetBpm: null
    });
  });

  it("suggests from the picked phase playlists, several at once; off for the surprise", async () => {
    render(<RecommendPanel {...props()} />);
    expect(backend.recommendInput).toMatchObject({ phases: [] });
    expect(screen.getByText("any playlist")).toBeInTheDocument();
    const group = within(screen.getByRole("toolbar", { name: "Recommend from phase" }));
    await userEvent.click(group.getByRole("button", { name: "Building" }));
    await userEvent.click(group.getByRole("button", { name: "Peak" }));
    expect(backend.recommendInput).toMatchObject({ phases: ["building", "peak"] });
    expect(group.getByRole("button", { name: "Peak" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(group.getByRole("button", { name: "Building" }));
    expect(backend.recommendInput).toMatchObject({ phases: ["peak"] });

    await pick("Scenario", /Surprise/);
    expect(group.getByRole("button", { name: "Peak" })).toBeDisabled();
    expect(screen.getByText("Hard (surprise)")).toBeInTheDocument();
  });

  it("between two tracks, also asks for what leads into the next one", () => {
    render(<RecommendPanel {...props()} next={track("nxt", { title: "Next One" })} />);
    expect(backend.recommendInput).toMatchObject({ lastId: "last", nextId: "nxt" });
    expect(screen.getByText(/After/)).toHaveTextContent("After Last One, before Next One");
  });

  it("shows each suggestion with its score and reasons; + or double-click adds it", async () => {
    backend.recommendations = [rec("x", 0.93), rec("y", 0.5)];
    const p = props();
    render(<RecommendPanel {...p} />);
    const list = within(screen.getByRole("listbox", { name: "Recommendations" }));
    const options = list.getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(within(options[0]).getByText("93")).toBeInTheDocument();
    expect(within(options[0]).getByText("8A→9A +1")).toBeInTheDocument();
    await userEvent.click(within(options[1]).getByRole("button", { name: "Add to set" }));
    expect(p.onAdd).toHaveBeenCalledWith("y");
    await userEvent.dblClick(options[0]);
    expect(p.onAdd).toHaveBeenCalledWith("x");
    expect(p.onPreview).toHaveBeenCalledWith("x");
  });

  it("↓ previews the next suggestion, Enter adds the one picked", async () => {
    backend.recommendations = [rec("x", 0.9), rec("y", 0.8), rec("z", 0.7)];
    const p = props();
    const { rerender } = render(<RecommendPanel {...p} previewId="x" />);
    const listbox = screen.getByRole("listbox", { name: "Recommendations" });
    listbox.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(p.onPreview).toHaveBeenLastCalledWith("y");
    rerender(<RecommendPanel {...p} previewId="y" />);
    await userEvent.keyboard("{Enter}");
    expect(p.onAdd).toHaveBeenCalledWith("y");
  });

  it("switches criteria on and off", async () => {
    render(<RecommendPanel {...props()} />);
    const criteria = within(screen.getByRole("toolbar", { name: "Match on" }));
    expect(criteria.getByRole("button", { name: "Key" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(criteria.getByRole("button", { name: "Key" }));
    expect(useSetBuilderStore.getState().criteria).toEqual({ bpm: true, key: false, energy: true });
    expect(backend.recommendInput?.criteria.key).toBe(false);
    expect(criteria.getByRole("button", { name: "Key" })).toHaveAttribute("aria-pressed", "false");
  });

  it("picks a scenario; the BPM ramp asks for its target", async () => {
    render(<RecommendPanel {...props()} />);
    expect(screen.getByRole("combobox", { name: "Scenario" })).toHaveTextContent("Smooth flow");
    await pick("Scenario", /^BPM ramp/);
    expect(screen.getByRole("combobox", { name: "Scenario" })).toHaveTextContent("BPM ramp");
    expect(backend.recommendInput).toMatchObject({ scenario: "bpm-ramp", rampTargetBpm: 130 });
    const target = screen.getByRole("spinbutton", { name: "Ramp target BPM" });
    await userEvent.clear(target);
    await userEvent.type(target, "136");
    expect(backend.recommendInput?.rampTargetBpm).toBe(136);
    await userEvent.click(screen.getByRole("button", { name: "Increase Ramp step" }));
    expect(backend.recommendInput?.rampStepBpm).toBe(2.5);
  });

  it("sets the BPM tolerance with the number field, kept in range", async () => {
    render(<RecommendPanel {...props()} />);
    const field = screen.getByRole("spinbutton", { name: "BPM tolerance" });
    await userEvent.click(screen.getByRole("button", { name: "Increase BPM tolerance" }));
    expect(backend.recommendInput?.bpmTolerancePct).toBe(4.5);
    field.focus();
    await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
    expect(backend.recommendInput?.bpmTolerancePct).toBe(9.5);
    await userEvent.clear(field);
    await userEvent.type(field, "35"); // "3" is taken as typed, "35" is out of range
    expect(backend.recommendInput?.bpmTolerancePct).toBe(3);
    await userEvent.tab(); // leaving clamps it to the top of the range
    expect(backend.recommendInput?.bpmTolerancePct).toBe(20);
    expect(field).toHaveValue("20");
    await userEvent.clear(field);
    await userEvent.type(field, "abc");
    await userEvent.tab(); // not a number: the value stays
    expect(field).toHaveValue("20");
  });

  it("sorts the suggestions by BPM, key or energy, back to best match", async () => {
    backend.recommendations = [
      { ...rec("x", 0.9), track: track("x", { energy: 6, bpm: 130 }) },
      { ...rec("y", 0.8), track: track("y", { energy: 9, bpm: 126 }) },
      { ...rec("z", 0.7), track: track("z", { energy: 8, bpm: 128 }) }
    ];
    render(<RecommendPanel {...props()} />);
    const shown = () =>
      within(screen.getByRole("listbox", { name: "Recommendations" }))
        .getAllByRole("option")
        .map((o) => o.querySelector(".text-sm")?.textContent);
    const sort = (name: string) =>
      userEvent.click(
        within(screen.getByRole("radiogroup", { name: "Sort" })).getByRole("radio", { name })
      );
    expect(shown()).toEqual(["Track x", "Track y", "Track z"]);
    await sort("Energy");
    await sort("Energy");
    expect(shown()).toEqual(["Track y", "Track z", "Track x"]);
    await sort("BPM");
    expect(shown()).toEqual(["Track y", "Track z", "Track x"]);
    await sort("Match");
    expect(shown()).toEqual(["Track x", "Track y", "Track z"]);
  });

  it("says when nothing fits, and asks for a first track without one", () => {
    const { rerender } = render(<RecommendPanel {...props()} />);
    expect(screen.getByText(/Nothing fits/)).toBeInTheDocument();
    rerender(<RecommendPanel {...props()} last={null} />);
    expect(screen.getByText("Add a track to the set to get recommendations")).toBeInTheDocument();
  });
});

describe("LibraryPanel", () => {
  const library = [
    track("1", {
      title: "Sunrise",
      artist: "Calm",
      genre: "Tech House",
      phases: ["warmup"],
      bpm: 124,
      energy: 5,
      camelot: "8A"
    }),
    track("2", {
      title: "Rager",
      artist: "Loud",
      genre: "Big Room",
      phases: ["hard"],
      bpm: 140,
      energy: 9,
      camelot: "3B"
    }),
    track("3", {
      title: "Anthem",
      artist: "Loud",
      genre: "Progressive House",
      phases: ["peak"],
      bpm: 128,
      energy: 7,
      camelot: "9A"
    })
  ];
  const sortButton = (name: string) =>
    within(screen.getByRole("radiogroup", { name: "Sort" })).getByRole("radio", { name });
  const props = () => ({
    library,
    inSet: new Set(["3"]),
    previewId: null,
    refreshing: false,
    onRefresh: vi.fn(),
    onPreview: vi.fn(),
    onAdd: vi.fn()
  });
  const titles = () =>
    within(screen.getByRole("listbox", { name: "Library" }))
      .queryAllByRole("option")
      .map((o) => o.querySelector(".text-sm")?.textContent);

  it("searches by title, artist and genre", async () => {
    render(<LibraryPanel {...props()} />);
    await userEvent.type(screen.getByRole("textbox", { name: "Search library" }), "loud big");
    await vi.waitFor(() => expect(titles()).toEqual(["Rager"]));
  });

  it("filters by phase playlist, a second click shows all again", async () => {
    render(<LibraryPanel {...props()} />);
    await userEvent.click(screen.getByRole("radio", { name: "Hard" }));
    expect(titles()).toEqual(["Rager"]);
    await userEvent.click(screen.getByRole("radio", { name: "Hard" }));
    expect(titles()).toEqual(["Sunrise", "Rager", "Anthem"]);
  });

  it("adds, refreshes and fades tracks already in the set", async () => {
    const p = props();
    render(<LibraryPanel {...p} />);
    const options = within(screen.getByRole("listbox", { name: "Library" })).getAllByRole("option");
    expect(options[2]).toHaveClass("opacity-50");
    await userEvent.dblClick(options[0]);
    expect(p.onAdd).toHaveBeenCalledWith("1");
    await userEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    expect(p.onRefresh).toHaveBeenCalled();
  });

  it("has no title sort; the buttons are the library order, BPM, key and energy", () => {
    render(<LibraryPanel {...props()} />);
    const names = within(screen.getByRole("radiogroup", { name: "Sort" }))
      .getAllByRole("radio")
      .map((r) => r.getAttribute("aria-label"));
    expect(names).toEqual(["Library", "BPM", "Key", "Energy"]);
  });

  it("sorted by key: a heading per key saying how it feels after the last track", () => {
    useSetBuilderStore.setState({ librarySort: { by: "key", desc: false } });
    render(<LibraryPanel {...props()} last={library[0]} />); // Sunrise, 8A
    expect(titles()).toEqual(["Rager", "Sunrise", "Anthem"]); // 3B, 8A, 9A
    const headings = screen.getAllByTestId("key-group").map((h) => h.textContent);
    expect(headings).toHaveLength(3);
    expect(headings[0]).toMatch(/D♭ major · 1 track.*Clashes.*from 8A/);
    expect(headings[1]).toMatch(/A minor · 1 track.*Same key: blends seamlessly/);
    expect(headings[2]).toMatch(/E minor · 1 track.*\+1: smooth lift/);
    // the tracks keep their places for screen readers, the headings aren't options
    expect(screen.getAllByRole("option")[0]).toHaveAttribute("aria-posinset", "1");
  });

  it("pins the heading of the key at the top while its tracks scroll by", async () => {
    useSetBuilderStore.setState({ librarySort: { by: "key", desc: false } });
    const many = [
      ...Array.from({ length: 40 }, (_, i) => track(`a${i}`, { title: `A${i}`, camelot: "8A" })),
      ...Array.from({ length: 40 }, (_, i) => track(`b${i}`, { title: `B${i}`, camelot: "9A" }))
    ];
    const { container } = render(<LibraryPanel {...props()} library={many} />);
    const listbox = screen.getByRole("listbox", { name: "Library" });
    const pinned = () => container.querySelector(".sticky [data-testid=key-group]");
    expect(pinned()).toBeNull(); // the first heading is in place at the top

    const scrollTo = async (rows: number) => {
      listbox.scrollTop = 44 * rows;
      await act(async () => {
        fireEvent.scroll(listbox);
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      });
    };
    await scrollTo(10);
    expect(pinned()).toHaveTextContent("A minor · 40 tracks");
    // rows 0-40 are 8A (heading + 40), 41 is 9A's heading: right below it, 9A is pinned
    await scrollTo(45);
    expect(pinned()).toHaveTextContent("E minor · 40 tracks");
    // as the next heading comes up, it pushes the pinned one out
    await scrollTo(40.5);
    expect((pinned() as HTMLElement).style.transform).toBe("translateY(-22px)");
  });

  it("sorts by BPM, energy and key; a third click goes back to library order", async () => {
    render(<LibraryPanel {...props()} />);
    await userEvent.click(sortButton("BPM"));
    expect(titles()).toEqual(["Sunrise", "Anthem", "Rager"]);
    expect(sortButton("BPM")).toHaveAttribute("aria-checked", "true");
    await userEvent.click(sortButton("BPM"));
    expect(titles()).toEqual(["Rager", "Anthem", "Sunrise"]);
    await userEvent.click(sortButton("BPM"));
    expect(titles()).toEqual(["Sunrise", "Rager", "Anthem"]);
    expect(sortButton("Library")).toHaveAttribute("aria-checked", "true");

    await userEvent.click(sortButton("Energy"));
    expect(titles()).toEqual(["Sunrise", "Anthem", "Rager"]);
    await userEvent.click(sortButton("Key"));
    expect(titles()).toEqual(["Rager", "Sunrise", "Anthem"]); // 3B, 8A, 9A
    expect(useSetBuilderStore.getState().librarySort).toEqual({ by: "key", desc: false });
  });

  it("sorts the whole match, not just the rows rendered", async () => {
    const many = Array.from({ length: 200 }, (_, i) =>
      track(String(i), { title: `T${i}`, bpm: 100 + i / 10 })
    );
    render(<LibraryPanel {...props()} library={many} />);
    expect(screen.getByText("200 tracks")).toBeInTheDocument();
    await userEvent.click(sortButton("BPM"));
    await userEvent.click(sortButton("BPM"));
    expect(titles()[0]).toBe("T199");
    await userEvent.click(screen.getByRole("radio", { name: "Hard" }));
    expect(screen.getByText("0 of 200")).toBeInTheDocument();
  });

  it("renders only the rows in view of a big library, the rest as spacer", () => {
    const many = Array.from({ length: 5000 }, (_, i) => track(String(i), { title: `T${i}` }));
    render(<LibraryPanel {...props()} library={many} />);
    const listbox = screen.getByRole("listbox", { name: "Library" });
    const options = within(listbox).getAllByRole("option");
    // no layout in the test DOM: a default screenful (30) plus the overscan (8)
    expect(options).toHaveLength(38);
    expect(options[0]).toHaveAttribute("aria-posinset", "1");
    expect(options[0]).toHaveAttribute("aria-setsize", "5000");
    const [, bottom] = [...listbox.children].filter((c) => c.getAttribute("aria-hidden"));
    expect((bottom as HTMLElement).style.height).toBe(`${(5000 - 38) * 44}px`);
  });

  it("keys pick through the whole library, scrolling to rows not rendered yet", async () => {
    const many = Array.from({ length: 1000 }, (_, i) => track(String(i), { title: `T${i}` }));
    const p = props();
    render(<LibraryPanel {...p} library={many} previewId={null} />);
    const listbox = screen.getByRole("listbox", { name: "Library" });
    Object.defineProperty(listbox, "clientHeight", { value: 440, configurable: true });
    listbox.focus();
    await userEvent.keyboard("{End}");
    expect(p.onPreview).toHaveBeenLastCalledWith("999");
    expect(listbox.scrollTop).toBe(1000 * 44 - 440);
    await userEvent.keyboard("{Enter}"); // nothing picked in this list yet (previewId null)
    expect(p.onAdd).not.toHaveBeenCalled();
  });

  it("scrolling moves the rendered window", async () => {
    const many = Array.from({ length: 1000 }, (_, i) => track(String(i), { title: `T${i}` }));
    render(<LibraryPanel {...props()} library={many} />);
    const listbox = screen.getByRole("listbox", { name: "Library" });
    Object.defineProperty(listbox, "clientHeight", { value: 440, configurable: true });
    listbox.scrollTop = 44 * 500;
    await act(async () => {
      fireEvent.scroll(listbox);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    const options = within(listbox).getAllByRole("option");
    expect(options[0]).toHaveAttribute("aria-posinset", String(500 - 8 + 1));
    expect(titles()).toContain("T500");
    expect(titles()).not.toContain("T0");
  });

  it("filters by keys picked on the Camelot wheel, compatible ones on request", async () => {
    render(<LibraryPanel {...props()} last={library[2]} />);
    await userEvent.click(screen.getByRole("button", { name: "Filter by key" }));
    const wheel = within(screen.getByRole("group", { name: "Camelot wheel" }));
    expect(wheel.getAllByRole("checkbox")).toHaveLength(24);

    await userEvent.click(wheel.getByRole("checkbox", { name: "8A" }));
    expect(wheel.getByRole("checkbox", { name: "8A" })).toHaveAttribute("aria-checked", "true");
    expect(titles()).toEqual(["Sunrise"]);

    // 8A's neighbours include 9A
    await userEvent.click(screen.getByRole("checkbox", { name: "+ compatible keys" }));
    expect(titles()).toEqual(["Sunrise", "Anthem"]);

    await userEvent.click(wheel.getByRole("checkbox", { name: "3B" }));
    expect(titles()).toEqual(["Sunrise", "Rager", "Anthem"]);
    expect(screen.getByRole("button", { name: "Filter by key" })).toHaveTextContent("8A 3B +");

    // one click: the set's last track's key
    await userEvent.click(screen.getByRole("button", { name: "Last track: 9A" }));
    expect(useSetBuilderStore.getState().libraryKeys).toEqual(["9A"]);

    await userEvent.click(screen.getByRole("button", { name: "Any key" }));
    expect(titles()).toEqual(["Sunrise", "Rager", "Anthem"]);
  });

  it("adds the keys an energy move away on request, outlined on the wheel", async () => {
    const more = [
      ...library,
      track("10", { title: "Boost", camelot: "10A" }),
      track("11", { title: "Semitone", camelot: "3A" }),
      track("12", { title: "Diagonal", camelot: "9B" }),
      track("13", { title: "Clash", camelot: "5B" })
    ];
    useSetBuilderStore.setState({ libraryKeys: ["8A"] });
    render(<LibraryPanel {...props()} library={more} />);
    await userEvent.click(screen.getByRole("button", { name: "Filter by key" }));
    expect(titles()).toEqual(["Sunrise"]);

    await userEvent.click(screen.getByRole("checkbox", { name: /\+ energy moves/ }));
    expect(useSetBuilderStore.getState().libraryKeysEnergy).toBe(true);
    // +2 boost (10A), +7 a semitone up (3A), diagonal (9B); not the ±1 neighbour (9A) nor a clash
    expect(titles().sort()).toEqual(["Boost", "Diagonal", "Semitone", "Sunrise"]);
    expect(screen.getByRole("button", { name: "Filter by key" })).toHaveTextContent("8A ±");

    const wheel = within(screen.getByRole("group", { name: "Camelot wheel" }));
    const move = (code: string) =>
      wheel.getByRole("checkbox", { name: code }).querySelector("path")!.getAttribute("data-move");
    expect(move("10A")).toBe("energy");
    expect(move("9A")).toBeNull();
    expect(
      wheel.getByRole("checkbox", { name: "10A" }).querySelector("title")!.textContent
    ).toMatch(/\+2 boost from 8A/);

    // with the compatible keys too, the neighbours are lit as such
    await userEvent.click(screen.getByRole("checkbox", { name: "+ compatible keys" }));
    expect(move("9A")).toBe("compatible");
    expect(titles()).toContain("Anthem");
  });

  it("leaves tracks with an unknown key out of a key filter", async () => {
    useSetBuilderStore.setState({ libraryKeys: ["8A"] });
    render(
      <LibraryPanel
        {...props()}
        library={[...library, track("4", { title: "No key", camelot: null })]}
      />
    );
    expect(titles()).toEqual(["Sunrise"]);
  });
});

describe("EnergyCurve", () => {
  const tracks = [track("1", { energy: 5 }), track("2", { energy: 7 })];
  /** The slot numbers along the bottom. */
  const slotLabels = (container: HTMLElement) =>
    [...container.querySelectorAll("text")].filter(
      (t) => /^\d+$/.test(t.textContent ?? "") && t.getAttribute("text-anchor") === "middle"
    );

  it("has a column per slot, at least 8 and 4 past the set's end, and no target to drag", () => {
    const { container, rerender } = render(<EnergyCurve tracks={tracks} />);
    expect(slotLabels(container)).toHaveLength(8);
    expect(container.querySelectorAll("circle.cursor-ns-resize")).toHaveLength(0);
    const ten = Array.from({ length: 10 }, (_, i) => track(String(i)));
    rerender(<EnergyCurve tracks={ten} />);
    expect(slotLabels(container)).toHaveLength(14);
  });

  it("selects a track from its point", () => {
    const onSelect = vi.fn();
    const { container } = render(<EnergyCurve tracks={tracks} onSelect={onSelect} />);
    fireEvent.click(container.querySelectorAll("circle.cursor-pointer")[1]);
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it("rings a set track in the player, pulsing on its beat only while it plays", () => {
    const three = [...tracks, track("3", { energy: 6, bpm: 120 })];
    const { getByTestId, rerender } = render(<EnergyCurve tracks={three} preview={three[2]} />);
    const ring = getByTestId("energy-playing");
    expect(ring.querySelector(".energy-ping")).toBeNull();
    rerender(<EnergyCurve tracks={three} preview={three[2]} playing />);
    expect(getByTestId("energy-playing").querySelector(".energy-ping")).not.toBeNull();
    expect(getByTestId("energy-playing").style.getPropertyValue("--beat")).toBe("0.500s");
  });

  it("shows a track not in the set where it would go, and the flow it makes", () => {
    const three = [...tracks, track("3", { energy: 6 })];
    const candidate = track("new", { title: "Candidate", energy: 9 });
    const { getByTestId, queryByTestId } = render(
      <EnergyCurve tracks={three} preview={candidate} insertAt={1} playing />
    );
    const ghost = getByTestId("energy-ghost");
    expect(queryByTestId("energy-playing")).toBeNull();
    expect(ghost).toHaveTextContent("E9 +4");
    expect(ghost.querySelector("title")).toHaveTextContent(
      "Candidate would be #2: E5 → E9 → E7 (then -2)"
    );
    // the flow from the track before the insert: #1, the candidate, then #2 and #3 shifted
    const flow = getByTestId("energy-ghost-flow").getAttribute("d")!;
    expect(flow.split(" L ")).toHaveLength(4);
    expect(flow).toContain(`,${10 + (1 - 8 / 9) * 140}`);
    expect(getByTestId("energy-ghost-flow")).toHaveClass("energy-breathe");
    expect(ghost.querySelector(".energy-ping")).not.toBeNull();
  });
});

describe("PreviewPlayer", () => {
  const cues: HotCue[] = [
    { slot: 0, label: "A", timeS: 0.1, comment: null },
    { slot: 1, label: "B", timeS: 32, comment: null },
    { slot: 4, label: "E", timeS: 128, comment: "drop" }
  ];
  const ready = async () => {
    await act(async () => player.instances.at(-1)!.emit("ready", 300));
  };

  it("plays the song file from memory with rekordbox's waveform, without decoding it", async () => {
    render(<PreviewPlayer track={track("1")} />);
    const ws = player.instances[0];
    // the player itself loads nothing by URL (no streaming, no range requests)
    expect(ws.options.url).toBeUndefined();
    expect(ws.options.media).toBeUndefined();
    expect(fetched).toEqual(["audio:///1"]);
    await vi.waitFor(() => expect(ws.loadBlob).toHaveBeenCalled());
    const [blob, peaks, duration] = ws.loadBlob.mock.calls[0];
    // by bytes, not instanceof: the mocked Response is Node's, so its Blob isn't jsdom's Blob
    expect(Array.from(new Uint8Array(await (blob as Blob).arrayBuffer()))).toEqual([1, 2, 3]);
    expect(peaks).toEqual([[0.2, 0.9, 0.5]]);
    expect(duration).toBe(300);
  });

  it("waits for the waveform, then falls back to decoding a track without one", async () => {
    backend.waveformLoading = true;
    const { rerender } = render(<PreviewPlayer track={track("1")} />);
    expect(player.instances).toHaveLength(0);
    expect(fetched).toEqual([]);
    backend.waveformLoading = false;
    backend.waveform = null;
    rerender(<PreviewPlayer track={track("1")} />);
    expect(player.instances).toHaveLength(1);
    const ws = player.instances[0];
    await vi.waitFor(() => expect(ws.loadBlob).toHaveBeenCalled());
    // no peaks: WaveSurfer decodes the blob for its waveform
    expect(ws.loadBlob.mock.calls[0][1]).toBeUndefined();
  });

  it("says so when the song file can't be read", async () => {
    render(<PreviewPlayer track={track("missing")} />);
    expect(await screen.findByText("The song file could not be read (404)")).toBeInTheDocument();
    expect(player.instances[0].loadBlob).not.toHaveBeenCalled();
  });

  it("starts a new track at hot cue B and plays", async () => {
    backend.cues = cues;
    render(<PreviewPlayer track={track("1")} />);
    await ready();
    const ws = player.instances[0];
    expect(ws.setTime).toHaveBeenCalledWith(32);
    expect(ws.play).toHaveBeenCalledTimes(1);
  });

  it("a next track (data already cached) starts only once its own player is ready", async () => {
    backend.cues = cues; // cues and waveform answer at once, as for a track heard before
    const { rerender } = render(<PreviewPlayer track={track("1")} />);
    await ready();
    rerender(<PreviewPlayer track={track("2")} />);
    const next = player.instances[1];
    await vi.waitFor(() => expect(next.loadBlob).toHaveBeenCalled());
    // not before its "ready": a play on a player still loading got lost
    expect(next.play).not.toHaveBeenCalled();
    await ready();
    expect(next.setTime).toHaveBeenCalledWith(32);
    expect(next.play).toHaveBeenCalledTimes(1);
    // and back to the first track: the same again, read afresh
    rerender(<PreviewPlayer track={track("1")} />);
    expect(fetched.filter((u) => u === "audio:///1")).toHaveLength(2);
    expect(player.instances[2].play).not.toHaveBeenCalled();
    await ready();
    expect(player.instances[2].play).toHaveBeenCalledTimes(1);
  });

  it("a click on the track already loaded plays it again from hot cue B", async () => {
    backend.cues = cues;
    render(<PreviewPlayer track={track("1")} />);
    await ready();
    const ws = player.instances[0];
    ws.setTime.mockClear();
    ws.play.mockClear();
    // paused somewhere else, then the same track clicked again (set list, library, curve)
    await act(async () => useSetBuilderStore.getState().setPreview("1"));
    expect(player.instances).toHaveLength(1); // same player, not reloaded
    expect(ws.setTime).toHaveBeenCalledWith(32);
    expect(ws.play).toHaveBeenCalledTimes(1);
    await act(async () => useSetBuilderStore.getState().setPreview("1"));
    expect(ws.play).toHaveBeenCalledTimes(2);
  });

  it("falls back to hot cue A, then to the top", async () => {
    backend.cues = [cues[0]];
    const { rerender } = render(<PreviewPlayer track={track("1")} />);
    await ready();
    expect(player.instances[0].setTime).toHaveBeenCalledWith(0.1);
    backend.cues = [];
    rerender(<PreviewPlayer track={track("2")} />);
    await ready();
    expect(player.instances[1].setTime).toHaveBeenCalledWith(0);
  });

  it("keys 1-8 jump to hot cues A-H, Space plays / pauses, typing is left alone", async () => {
    backend.cues = cues;
    render(
      <>
        <input aria-label="elsewhere" />
        <PreviewPlayer track={track("1")} />
      </>
    );
    await ready();
    const ws = player.instances[0];
    ws.setTime.mockClear();
    await userEvent.keyboard("5");
    expect(ws.setTime).toHaveBeenLastCalledWith(128);
    await userEvent.keyboard("3"); // no hot cue C: nothing
    expect(ws.setTime).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { code: "Numpad1" });
    expect(ws.setTime).toHaveBeenLastCalledWith(0.1);
    fireEvent.keyDown(window, { code: "Space" });
    expect(ws.playPause).toHaveBeenCalledTimes(1);

    // in a focused track list (picked with the arrows) the hot cue keys still play
    ws.setTime.mockClear();
    const list = document.createElement("div");
    list.setAttribute("data-track-list", "");
    list.setAttribute("role", "listbox");
    list.tabIndex = 0;
    document.body.append(list);
    list.focus();
    await userEvent.keyboard("2");
    expect(ws.setTime).toHaveBeenLastCalledWith(32);
    list.remove();

    ws.setTime.mockClear();
    screen.getByRole("textbox", { name: "elsewhere" }).focus();
    await userEvent.keyboard("2");
    expect(ws.setTime).not.toHaveBeenCalled();
  });

  it("flags each hot cue on the waveform with its name, above the waveform", async () => {
    backend.cues = cues;
    render(<PreviewPlayer track={track("1")} />);
    await ready();
    const overlay = screen.getByTestId("cue-markers");
    // on top of WaveSurfer's own layers, and only the flags take clicks
    expect(overlay).toHaveClass("z-10", "pointer-events-none");
    const flag = within(overlay).getByRole("button", { name: "Hot cue E drop" });
    expect(flag).toHaveTextContent("Edrop");
    expect(flag).toHaveClass("pointer-events-auto");
    expect(flag.parentElement).toHaveStyle({ left: `${(128 / 300) * 100}%` });
    await userEvent.click(flag);
    expect(player.instances[0].setTime).toHaveBeenLastCalledWith(128);
    expect(within(overlay).getAllByRole("button")).toHaveLength(3);
  });

  it("marks where the next track starts: the downbeat of the last hot cue", async () => {
    // 120 BPM, a bar every 2 s, MP3 delay 50 ms; the last hot cue a bit after the bar at 200 s
    backend.song = {
      encoderDelayMs: 50,
      beatGrid: {
        beats: Array.from({ length: 600 }, (_, i) => ({
          offsetMs: i * 500,
          beatWithinBar: (i % 4) + 1,
          bpm: 120
        }))
      }
    };
    render(
      <PreviewPlayer
        track={track("1", { mix: { mixInS: 30, mixOutS: 200.4 } })}
        next={track("2", { title: "Follower" })}
      />
    );
    await ready();
    const flag = within(screen.getByTestId("next-marker")).getByRole("button", {
      name: "Next track starts here: Follower"
    });
    expect(flag).toHaveTextContent("NEXT ▶Follower");
    expect(flag.parentElement).toHaveStyle({ left: `${(199.95 / 300) * 100}%` });
    // a click plays the lead-in up to it (8 bars of 2 s)
    await userEvent.click(flag);
    expect(player.instances[0].setTime.mock.lastCall![0]).toBeCloseTo(183.95);
    backend.song = null;
  });

  it("without an outro cue the next track starts 32 beats before the end", async () => {
    render(<PreviewPlayer track={track("1")} />);
    await ready();
    const flag = within(screen.getByTestId("next-marker")).getByRole("button");
    expect(flag).toHaveAccessibleName("Next track starts here");
    expect(flag.parentElement).toHaveStyle({ left: `${((240 - 15) / 300) * 100}%` });
  });

  it("shows the cue buttons, only the ones set clickable", async () => {
    backend.cues = cues;
    render(<PreviewPlayer track={track("1")} />);
    await ready();
    expect(screen.getByRole("button", { name: "2 · B" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "3 · C" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "5 · E" }));
    expect(player.instances[0].setTime).toHaveBeenLastCalledWith(128);
  });

  it("picks the output device from the dropdown; the slider sets the volume", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        enumerateDevices: async () => [
          { kind: "audiooutput", deviceId: "default", label: "Default" },
          { kind: "audiooutput", deviceId: "usb-1", label: "Headphones (USB)" },
          { kind: "audioinput", deviceId: "mic", label: "Mic" }
        ],
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }
    });
    render(<PreviewPlayer track={track("1")} />);
    await ready();
    const output = screen.getByRole("combobox", { name: "Preview output" });
    expect(output).toHaveTextContent("Default output");
    await userEvent.click(output);
    // the system's own "default" alias and inputs are not offered twice
    expect(await screen.findAllByRole("option")).toHaveLength(2);
    await userEvent.click(screen.getByRole("option", { name: "Headphones (USB)" }));
    expect(useSetBuilderStore.getState().outputDeviceId).toBe("usb-1");
    expect(player.sinks).toContain("usb-1");
    await pick("Preview output", "Default output");
    expect(useSetBuilderStore.getState().outputDeviceId).toBe("");

    const volume = screen.getByRole("slider", { name: "Preview volume" });
    volume.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(useSetBuilderStore.getState().volume).toBeCloseTo(0.81);
    await userEvent.keyboard("{Home}");
    expect(useSetBuilderStore.getState().volume).toBe(0);
  });

  it("plays on the chosen output device", async () => {
    useSetBuilderStore.setState({ outputDeviceId: "headphones" });
    render(<PreviewPlayer track={track("1")} />);
    await ready();
    expect(player.sinks).toContain("headphones");
  });
});
