/** @vitest-environment jsdom */
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import type { Region } from "@backend/nest/features/led/led.types";
import { lookFromRegion, type SavedLook } from "@backend/nest/features/led/look-library";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const NAMES = ["Solid", "Fest Strobe", "Fest Comet"];
const backend = vi.hoisted(() => ({
  looks: [] as unknown[],
  saveLooks: vi.fn(),
  upsert: vi.fn(async () => undefined),
  preview: vi.fn(async () => undefined),
  setData: vi.fn()
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock("@render/utils/use-song-main-color", () => ({
  useSongColors: () => [
    [0, 0, 255],
    [255, 0, 200]
  ]
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    songSettings: { useQuery: () => ({ data: { songId: "s" } }) },
    looks: { useQuery: () => ({ data: backend.looks, isLoading: false }) },
    saveLooks: { useMutation: () => ({ mutate: backend.saveLooks }) },
    wledListDevices: { useQuery: () => ({ data: [{ id: "d" }] }) },
    wledGetCatalog: { useQuery: () => ({ data: { effects: NAMES } }) },
    useUtils: () => ({
      looks: { setData: backend.setData, invalidate: vi.fn() },
      wledListDevices: { fetch: async () => [{ id: "d" }] },
      wledGetCatalog: { fetch: async () => ({ effects: NAMES }) },
      client: {
        ledUpsertRegion: { mutate: backend.upsert },
        ledPreviewAt: { mutate: backend.preview }
      }
    })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

const { EffectBank } = await import("@render/components/EffectBank");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");
const { toast } = await import("sonner");

const region = (id: string, startMs: number, extra: Partial<Region> = {}): Region => ({
  id,
  songId: "s",
  label: id,
  startMs,
  endMs: startMs + 4000,
  effect: {
    ...DEFAULT_WLED_EFFECT,
    fx: 0,
    col: [
      [255, 0, 0],
      [0, 0, 0],
      [0, 0, 0]
    ]
  },
  ...extra
});

const look = (id: string, name: string, effectName: string, kind: SavedLook["kind"]): SavedLook =>
  lookFromRegion(
    region("src", 0, {
      effect: {
        ...DEFAULT_WLED_EFFECT,
        fx: 9,
        ix: 200,
        col: [
          [255, 0, 0],
          [0, 0, 0],
          [0, 255, 255]
        ]
      }
    }),
    { id, name, kind, effectName },
    [
      [255, 0, 0],
      [0, 255, 255]
    ]
  );

/** Regions in the store, some of them selected (the first is the one the editor shows). */
function load(regions: Region[], selectedIds: string[]) {
  useWavesurferStore.setState({
    ledRegions: Object.fromEntries(regions.map((r) => [r.id, r])),
    selectedIds,
    selectedRegion: selectedIds.length ? ({ id: selectedIds[0] } as never) : null,
    bpm: 120,
    beatTimesMs: Array.from({ length: 64 }, (_, i) => i * 500),
    barTimesMs: [0],
    livePreview: false
  });
}
const open = () => userEvent.click(screen.getByRole("button", { name: /Bank/ }));
const stored = () => useWavesurferStore.getState().ledRegions;

describe("EffectBank", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    backend.looks = [];
    load([region("a", 0), region("b", 4000)], []);
  });

  it("says how to start when nothing is saved and nothing selected", async () => {
    render(<EffectBank songId="s" />);
    await open();
    const bank = screen.getByRole("dialog", { name: "Effect bank" });
    expect(bank).toHaveTextContent("Select a region to save its look.");
    expect(bank).toHaveTextContent("Nothing saved yet.");
  });

  it("saves the selected region's look under a name, for the music picked", async () => {
    load([region("a", 0, { effect: { ...DEFAULT_WLED_EFFECT, fx: 1, ix: 123 } })], ["a"]);
    render(<EffectBank songId="s" />);
    await open();
    // named after its effect to start with
    const name = screen.getByRole("textbox", { name: "Look name" });
    expect(name).toHaveValue("Strobe");
    await userEvent.clear(name);
    await userEvent.type(name, "Peak strobe");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Made for" }), "drop");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(backend.saveLooks).toHaveBeenCalledTimes(1);
    const [saved] = backend.saveLooks.mock.calls[0][0] as SavedLook[];
    expect(saved).toMatchObject({
      name: "Peak strobe",
      kind: "drop",
      effectName: "Fest Strobe",
      lengthMs: 4000
    });
    expect(saved.effect.ix).toBe(123);
    // shown right away, before the backend answers
    expect(backend.setData).toHaveBeenCalledWith(undefined, [saved]);
  });

  it("does not save a look without a name", async () => {
    load([region("a", 0)], ["a"]);
    render(<EffectBank songId="s" />);
    await open();
    await userEvent.clear(screen.getByRole("textbox", { name: "Look name" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("lists the looks by the music they are for, numbered for the keys", async () => {
    backend.looks = [
      look("c", "Soft waves", "Fest Comet", "calm"),
      look("d", "Peak strobe", "Fest Strobe", "drop")
    ];
    load([region("a", 0)], ["a"]);
    render(<EffectBank songId="s" />);
    await open();
    const rows = screen.getAllByTitle(/^Put /).map((b) => b.textContent);
    // drops first: key 1 is the strobe
    expect(rows).toEqual(["1Peak strobeStrobe", "2Soft wavesComet"]);
    expect(screen.getByRole("button", { name: /Bank/ })).toHaveTextContent("2");
  });

  it("puts a look on every selected region in the song's colors, as one change", async () => {
    backend.looks = [look("d", "Peak strobe", "Fest Strobe", "drop")];
    load([region("a", 0), region("b", 4000), region("c", 8000)], ["a", "b"]);
    const changes: unknown[] = [];
    const unsubscribe = useWavesurferStore.subscribe((s, prev) => {
      if (s.ledRegions !== prev.ledRegions) changes.push(s.ledRegions);
    });
    render(<EffectBank songId="s" />);
    await open();
    await userEvent.click(screen.getByTitle(/Put "Peak strobe"/));
    await waitFor(() => expect(backend.upsert).toHaveBeenCalledTimes(2));
    unsubscribe();

    for (const id of ["a", "b"]) {
      expect(stored()[id].effect).toMatchObject({ fx: 1, fxName: "Fest Strobe", ix: 200 });
      // the look's red and cyan became the song's blue and pink
      expect(stored()[id].effect.col).toEqual([
        [0, 0, 255],
        [0, 0, 0],
        [255, 0, 200]
      ]);
      expect(stored()[id].label).toBe(id);
    }
    expect(stored().c.effect.fx).toBe(0);
    // one store change: one undo step
    expect(changes).toHaveLength(1);
    expect(toast).toHaveBeenCalledWith('"Peak strobe" on 2 regions. Ctrl+Z undoes it.');
  });

  it("a linked copy takes the look through its original", async () => {
    backend.looks = [look("d", "Peak strobe", "Fest Strobe", "drop")];
    load([region("a", 0), region("b", 4000, { parentId: "a" })], ["b"]);
    render(<EffectBank songId="s" />);
    await open();
    await userEvent.click(screen.getByTitle(/Put "Peak strobe"/));
    await waitFor(() => expect(backend.upsert).toHaveBeenCalledTimes(1));
    expect(backend.upsert.mock.calls[0][0]).toMatchObject({ id: "a" });
    // the store re-fits the copy to its original
    expect(stored().b.effect.fx).toBe(1);
    expect(stored().b.parentId).toBe("a");
  });

  it("says so when the strip doesn't have the look's effect, and changes nothing", async () => {
    backend.looks = [look("x", "Lost", "Fest Gone", "drop")];
    load([region("a", 0)], ["a"]);
    render(<EffectBank songId="s" />);
    await open();
    await userEvent.click(screen.getByTitle(/Put "Lost"/));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(backend.upsert).not.toHaveBeenCalled();
    expect(stored().a.effect.fx).toBe(0);
  });

  it("the number keys use the looks without opening the bank", async () => {
    backend.looks = [
      look("c", "Soft waves", "Fest Comet", "calm"),
      look("d", "Peak strobe", "Fest Strobe", "drop")
    ];
    load([region("a", 0)], ["a"]);
    render(<EffectBank songId="s" />);
    fireEvent.keyDown(window, { code: "Digit2" });
    await waitFor(() => expect(backend.upsert).toHaveBeenCalledTimes(1));
    expect(stored().a.effect.fxName).toBe("Fest Comet");
  });

  it("the number keys do nothing without a selection, while typing, with Ctrl, or while marking sections", async () => {
    backend.looks = [look("d", "Peak strobe", "Fest Strobe", "drop")];
    render(<EffectBank songId="s" />);
    fireEvent.keyDown(window, { code: "Digit1" });

    load([region("a", 0)], ["a"]);
    const input = document.body.appendChild(document.createElement("input"));
    fireEvent.keyDown(input, { code: "Digit1" });
    fireEvent.keyDown(window, { code: "Digit1", ctrlKey: true });
    fireEvent.keyDown(window, { code: "Digit9" });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(backend.upsert).not.toHaveBeenCalled();
    input.remove();
  });

  it("deletes a look from the bank", async () => {
    backend.looks = [
      look("c", "Soft waves", "Fest Comet", "calm"),
      look("d", "Peak strobe", "Fest Strobe", "drop")
    ];
    render(<EffectBank songId="s" />);
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Delete Peak strobe" }));
    expect((backend.saveLooks.mock.calls[0][0] as SavedLook[]).map((l) => l.id)).toEqual(["c"]);
  });

  it("the looks wait for a selection", async () => {
    backend.looks = [look("d", "Peak strobe", "Fest Strobe", "drop")];
    render(<EffectBank songId="s" />);
    await open();
    expect(screen.getByTitle("Select regions first")).toBeDisabled();
  });

  it("opens over the whole window, not cut off by its column, and stays open for the next look", async () => {
    backend.looks = [look("1", "Drop A", "Fest Strobe", "drop")];
    load([region("a", 0)], ["a"]);
    const { container } = render(<EffectBank songId="s" />);
    await open();
    const bank = screen.getByRole("dialog", { name: "Effect bank" });
    expect(container).not.toContainElement(bank);
    // the number keys are not typed into its name box
    await userEvent.keyboard("1");
    await waitFor(() => expect(backend.upsert).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole("button", { name: /Drop A.*Strobe/ }));
    await waitFor(() => expect(backend.upsert).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("dialog", { name: "Effect bank" })).toBeInTheDocument();
  });

  it("closes on Escape without the key reaching the player", async () => {
    render(<EffectBank songId="s" />);
    await open();
    const reached = vi.fn();
    window.addEventListener("keydown", reached);
    await userEvent.keyboard("{Escape}");
    window.removeEventListener("keydown", reached);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(reached).not.toHaveBeenCalled();
  });
});
