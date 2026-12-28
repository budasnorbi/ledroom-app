/** @vitest-environment jsdom */
import type { Region } from "@backend/nest/features/led/led.types";
import { ReviewButton, ShowReview } from "@render/plugins/ShowReview";
import { RegionNote } from "@render/plugins/RegionNote";
import { changeReview } from "@render/store/review.store";
import { EMPTY_REVIEW } from "@render/utils/show-review";
import { useDjStore } from "@render/store/dj.store";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    generatedShow: { useQuery: () => ({ data: { why: { b: "the riff" } } }) },
    wledListDevices: { useQuery: () => ({ data: [] }) },
    wledGetCatalog: { useQuery: () => ({ data: undefined }) }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

const region = (id: string, startMs: number, endMs: number, layer = 0, hidden = false) =>
  ({
    id,
    songId: "s",
    label: `Look ${id}`,
    startMs,
    endMs,
    layer,
    hidden,
    effect: { fx: 1, fxName: "Fest Bars", col: [[255, 0, 0]] }
  }) as unknown as Region;

beforeEach(() => {
  localStorage.clear();
  changeReview("s", { ...EMPTY_REVIEW, at: undefined });
  useWavesurferStore.getState().setLedRegions({
    c: region("c", 8000, 12_000),
    b: region("b", 0, 8000, 1),
    a: region("a", 0, 8000),
    h: region("h", 0, 8000, 2, true)
  });
});
afterEach(cleanup);

const show = () => render(<ShowReview songId="s" title="My song" />);
const looped = () => useWavesurferStore.getState().loopRegionId;
const note = () => screen.getByRole("textbox");

it("loops region after region and copies every note as one message", async () => {
  const user = userEvent.setup();
  const view = show();
  expect(screen.getByText("Region 1 of 3")).toBeInTheDocument(); // the hidden one plays nothing
  expect(looped()).toBe("a");
  expect(note()).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(looped()).toBe("b");
  expect(note()).toHaveFocus();
  await user.keyboard("too busy{Enter}");
  expect(looped()).toBe("c");
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(note()).toHaveValue("too busy");
  await user.keyboard("{Enter}{Enter}");
  expect(screen.getByText("The whole show")).toBeInTheDocument();
  expect(looped()).toBeNull();
  await user.type(note(), "good colors");
  await user.click(screen.getByRole("button", { name: "Copy for Claude" }));
  const text = await navigator.clipboard.readText();
  expect(text).toContain('LEDroom show review · song s "My song"');
  expect(text).toContain("3 of 3 regions looked at, 1 with a note");
  expect(text).toContain("About the whole show: good colors");
  expect(text).toContain('region b "Look b" · layer 2');
  expect(text).toContain("Generator: the riff");
  expect(text).toContain('Plays together with: a "Look a" (layer 1)');
  expect(text).toContain("Note: too busy");
  expect(text).not.toContain('region a "');
  view.unmount();
});

it("goes on where the DJ stopped, with the notes kept", async () => {
  const user = userEvent.setup();
  const view = show();
  await user.keyboard("first{Enter}second");
  view.unmount();
  expect(looped()).toBeNull();
  show();
  expect(screen.getByText("Region 2 of 3")).toBeInTheDocument();
  expect(note()).toHaveValue("second");
  expect(looped()).toBe("b");
});

it("goes to the region clicked in the timeline, and shows its note there and under the region", async () => {
  const user = userEvent.setup();
  let click = (_: { id: string }) => {};
  const plugin = { on: (_: string, f: typeof click) => ((click = f), () => {}) };
  useWavesurferStore.getState().setRegionsPlugin(plugin as never);
  const view = show();
  await user.keyboard("too dark");
  act(() => click({ id: "c" }));
  expect(screen.getByText("Region 3 of 3")).toBeInTheDocument();
  expect(looped()).toBe("c");
  expect(note()).toHaveValue("");
  act(() => click({ id: "a" }));
  expect(note()).toHaveValue("too dark");
  view.unmount();
  useWavesurferStore.getState().setRegionsPlugin(null);
  // the review closed: the region's own settings show it, and an edit there counts in the review
  const own = render(<RegionNote region={region("a", 0, 8000)} />);
  expect(note()).toHaveValue("too dark");
  await user.type(note(), "!");
  own.unmount();
  show();
  expect(note()).toHaveValue("too dark!");
});

it("cannot start in DJ mode, where rekordbox plays", () => {
  useDjStore.setState({ enabled: true });
  render(<ReviewButton songId="s" />);
  expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
  useDjStore.setState({ enabled: false });
});
