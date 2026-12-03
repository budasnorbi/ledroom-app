/** @vitest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  saved: { data: null as unknown, isFetched: true },
  save: vi.fn(),
  structure: null as unknown
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    songMarks: { useQuery: () => backend.saved },
    saveSongMarks: { useMutation: () => ({ mutate: backend.save }) },
    useUtils: () => ({ songMarks: { setData: vi.fn() } })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);
vi.mock("@render/utils/use-song-structure", () => ({
  useSongStructure: () => backend.structure
}));

const { SectionMarksPanel, useSectionMarking, editMarks } =
  await import("@render/components/SectionMarks");

/** The Generate menu's marking item, as a plain switch. */
const MarkingSwitch = () => {
  const marking = useSectionMarking("1");
  return marking.ready ? (
    <button type="button" role="switch" aria-checked={marking.on} onClick={marking.toggle} />
  ) : null;
};
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");

/** 64 beats, 500 ms apart; detected: 16 calm, 16 build, 32 drop. */
const BEAT_MS = Array.from({ length: 64 }, (_, i) => i * 500);
const kind = [
  ...new Array(16).fill("calm"),
  ...new Array(16).fill("build"),
  ...new Array(32).fill("drop")
];
const structure = {
  loud: [],
  bass: [],
  energy: [],
  kind,
  gap: kind.map(() => false),
  boundaries: [0],
  firstBar: 0
};

let playheadS = 0;
const ws = { getCurrentTime: () => playheadS, isPlaying: () => false };

const ui = () =>
  render(
    <>
      <MarkingSwitch />
      <SectionMarksPanel songId="1" title="Song" />
    </>
  );
const press = (code: string) => fireEvent.keyDown(window, { code });
const marks = () => useWavesurferStore.getState().sectionMarks;

describe("section marking", () => {
  beforeEach(() => {
    backend.saved = { data: null, isFetched: true };
    backend.save.mockReset();
    backend.structure = structure;
    playheadS = 0;
    useWavesurferStore.setState({
      ws: ws as never,
      sectionMarks: null,
      songEnergy: { beatMs: BEAT_MS, energy: [], structure: structure as never }
    });
  });
  afterEach(() => vi.useRealTimers());

  it("is off until switched on, then loads the saved marks", async () => {
    backend.saved = { data: { marks: [{ beat: 32, kind: "drop" }] }, isFetched: true };
    ui();
    expect(screen.queryByText(/Mark at the playhead/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch"));
    expect(marks()).toEqual([{ beat: 32, kind: "drop" }]);
    expect(screen.getByText(/Mark at the playhead/)).toBeInTheDocument();
  });

  it("marks at the nearest beat with keys 1–6, 0 removes, and saves with the audio levels", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    ui();
    await userEvent.click(screen.getByRole("switch"));
    playheadS = 8.1; // beat 16
    press("Digit3");
    playheadS = 15.8; // beat 32
    press("Digit4");
    expect(marks()).toEqual([
      { beat: 16, kind: "build" },
      { beat: 32, kind: "drop" }
    ]);
    press("Digit0"); // nearest to beat 32
    expect(marks()).toEqual([{ beat: 16, kind: "build" }]);
    press("Digit4");
    act(() => void vi.advanceTimersByTime(1000));
    expect(backend.save).toHaveBeenCalledTimes(1);
    expect(backend.save.mock.calls[0][0]).toMatchObject({
      songId: "1",
      title: "Song",
      marks: [
        { beat: 16, kind: "build" },
        { beat: 32, kind: "drop" }
      ],
      features: { beatMs: BEAT_MS, firstBar: 0 }
    });
  });

  it("scores the detection against the marks", async () => {
    ui();
    await userEvent.click(screen.getByRole("switch"));
    playheadS = 8;
    press("Digit3");
    playheadS = 16;
    press("Digit4");
    const score = await screen.findByText(/Beats labelled right/);
    expect(score.textContent).toContain("Beats labelled right: 100%");
    expect(score.textContent).toContain("Drops 1/1 found, 0 fake");
  });

  it("ignores keys while typing and when marking is off", async () => {
    ui();
    press("Digit4");
    expect(marks()).toBeNull();
    await userEvent.click(screen.getByRole("switch"));
    const input = document.createElement("input");
    document.body.append(input);
    fireEvent.keyDown(input, { code: "Digit4" });
    expect(marks()).toEqual([]);
    input.remove();
  });
});

describe("editMarks", () => {
  it("replaces a mark on the same beat", () => {
    expect(editMarks([{ beat: 4, kind: "build" }], 4, "drop")).toEqual([{ beat: 4, kind: "drop" }]);
  });
  it("removes nothing when there are no marks", () => {
    expect(editMarks([], 4, null)).toEqual([]);
  });
});
