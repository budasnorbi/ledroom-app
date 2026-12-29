/** @vitest-environment jsdom */
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import type { Region } from "@backend/nest/features/led/led.types";
import { steadyTempo } from "@backend/nest/features/led/tempo";
import type { VersionPick } from "@backend/nest/features/led/version-picks";
import { VersionsButton } from "@render/plugins/Versions";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { setHistoryApplier } from "@render/utils/region-history";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const save = vi.hoisted(() => vi.fn());
const approve = vi.hoisted(() => vi.fn());
const another = vi.hoisted(() => vi.fn(async () => undefined));
const state = vi.hoisted(() => ({
  generated: undefined as object | undefined,
  review: null as string | null,
  arrangementOk: false,
  palette: null as number[][] | null,
  picks: {} as Record<string, unknown[]>
}));
const effects = ["Solid", "Fest Meteor", "Fest Laser", "Fest Collide", "Fest Shutter"];
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    songSettings: {
      useQuery: () => ({
        data: {
          songId: "s",
          review: state.review,
          arrangementOk: state.arrangementOk,
          palette: state.palette
        }
      })
    },
    updateSongSettings: { useMutation: () => ({ mutate: approve }) },
    generatedShow: { useQuery: () => ({ data: state.generated }) },
    anotherShow: { useMutation: () => ({ mutateAsync: another }) },
    wledListDevices: { useQuery: () => ({ data: [{ id: "d" }] }) },
    wledGetCatalog: {
      useQuery: () => ({
        data: { effects, fxdata: effects.map(() => ";;!;1;ix=64"), paletteDefs: {} }
      })
    },
    ledVersionPicks: { useQuery: () => ({ data: state.picks }) },
    ledSaveVersionPicks: { useMutation: () => ({ mutate: save }) },
    useUtils: () => ({
      ledVersionPicks: { setData: (_: unknown, next: never) => (state.picks = next) }
    })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

beforeEach(() => {
  localStorage.clear();
  state.review = null;
  state.arrangementOk = false;
  state.palette = null;
  state.picks = {};
  state.generated = undefined;
  another.mockClear();
  save.mockClear();
  approve.mockClear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const drop = {
    id: "a",
    songId: "s",
    label: "Drop: Meteor",
    startMs: 0,
    endMs: 8000,
    effect: {
      ...DEFAULT_WLED_EFFECT,
      fx: 1,
      fxName: "Fest Meteor",
      period: 1,
      clock: true,
      col: [
        [0, 60, 255],
        [0, 0, 0],
        [0, 230, 255]
      ]
    }
  } as Region;
  useWavesurferStore.setState({ tempo: steadyTempo(500), loopRegionId: null });
  useWavesurferStore.getState().setLedRegions({ a: drop });
  setHistoryApplier(() => undefined);
});
afterEach(() => {
  cleanup();
  setHistoryApplier(null);
});

const open = async (songId = "s") => {
  const user = userEvent.setup();
  const view = render(<VersionsButton songId={songId} title="Song" />);
  await user.click(screen.getByRole("button", { name: "Pick looks" }));
  return { user, view, part: within(screen.getByRole("region", { name: "Drop: Meteor" })) };
};
/** The effects on air during the drop, as an offer names them. */
const inShow = () =>
  Object.values(useWavesurferStore.getState().ledRegions)
    .sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0))
    .map((r) => r.effect.fxName)
    .join(" + ");
const lastSaved = () => save.mock.lastCall![0].picks as VersionPick[];

it("names the versions only after a pick, keeps the pick and puts it in the show", async () => {
  const { user, view, part } = await open();
  expect(part.queryByText(/Today's show/)).toBeNull();
  const buttons = part.getAllByRole("button", { name: /^Pick/ });
  expect(buttons).toHaveLength(4);
  await user.click(buttons[0]);
  view.rerender(<VersionsButton songId="s" title="Song" />);
  expect(part.getByText(/Today's show: Meteor/)).toBeInTheDocument();
  const { offers } = lastSaved()[0];
  // one that changes the show
  await user.click(buttons[offers.findIndex((o) => o.effect !== "Fest Meteor")]);
  view.rerender(<VersionsButton songId="s" title="Song" />);
  expect(lastSaved()).toHaveLength(1);
  const picked = offers.find((o) => o.key === lastSaved()[0].picked)!;
  await user.click(screen.getByRole("button", { name: "Put my picks in the show" }));
  expect(inShow()).toBe(picked.effect);
  expect(lastSaved()).toMatchObject([{ kind: "Drop", picked: picked.key, applied: true }]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("gives an arrangement's part effects in the song's colors, not in the part's own", async () => {
  const pink = [255, 60, 170];
  state.palette = [pink, [110, 0, 255]];
  state.arrangementOk = true;
  const { a } = useWavesurferStore.getState().ledRegions;
  const col = [[255, 0, 0], [0, 0, 0], [0, 0, 0]] as typeof a.effect.col; // prettier-ignore
  const effect = { ...a.effect, fx: 0, fxName: "Solid", col };
  useWavesurferStore.getState().setLedRegions({ a: { ...a, effect } });
  const { user, view, part } = await open();
  const buttons = part.getAllByRole("button", { name: /^Pick/ });
  await user.click(buttons[0]);
  const { offers } = lastSaved()[0];
  await user.click(buttons[offers.findIndex((o) => o.key.endsWith("|Song"))]);
  view.rerender(<VersionsButton songId="s" title="Song" />);
  await user.click(screen.getByRole("button", { name: "Put my picks in the show" }));
  expect(inShow()).not.toBe("Solid");
  for (const r of Object.values(useWavesurferStore.getState().ledRegions))
    expect([pink, [110, 0, 255]]).toContainEqual(r.effect.col[0]);
});

it("picks the rest after earlier picks, marked as not the DJ's own until they pick it", async () => {
  const offers = [{ key: "x", effect: "Fest Shutter" }];
  state.picks = { other: [{ at: "", regionId: "r", kind: "Drop", picked: "x", offers }] };
  const { user, view, part } = await open();
  await user.click(screen.getByRole("button", { name: "Pick the rest for me" }));
  view.rerender(<VersionsButton songId="s" title="Song" />);
  expect(lastSaved()).toMatchObject([{ regionId: "a", auto: true }]);
  expect(part.getByText(/picked for you/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Pick the rest for me" })).toBeDisabled();
  await user.click(part.getByRole("button", { pressed: true }));
  expect(lastSaved()).toHaveLength(1);
  expect(lastSaved()[0].auto).toBeUndefined();
  view.rerender(<VersionsButton songId="s" title="Song" />);
  await user.click(screen.getByRole("button", { name: "Put my picks in the show" }));
  expect(inShow()).toBe("Fest Shutter");
});

it("makes another show, with the picks put in this one first; not of one made by hand", async () => {
  await open();
  expect(screen.queryByRole("button", { name: "Another show" })).toBeNull();
  cleanup();
  state.generated = {};
  const { user, view, part } = await open();
  const buttons = part.getAllByRole("button", { name: /^Pick/ });
  await user.click(buttons[0]);
  const { offers } = lastSaved()[0];
  await user.click(buttons[offers.findIndex((o) => o.effect !== "Fest Meteor")]);
  view.rerender(<VersionsButton songId="s" title="Song" />);
  await user.click(screen.getByRole("button", { name: "Another show" }));
  expect(inShow()).not.toBe("Fest Meteor");
  expect(another).toHaveBeenCalledWith({ songId: "s" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("shows four more on request, unnamed, and can go back and pick from them", async () => {
  const { user, view, part } = await open();
  const again = () => view.rerender(<VersionsButton songId="s" title="Song" />);
  await user.click(part.getByRole("button", { name: "Show 4 more" }));
  again();
  expect(part.getByText("Looks 5–8 of 8")).toBeInTheDocument();
  expect(part.queryByText(/colors/)).toBeNull();
  expect(screen.getByText("0 of 1 parts picked")).toBeInTheDocument();
  expect(lastSaved()).toMatchObject([{ picked: "more" }]);
  expect(lastSaved()[0].offers).toHaveLength(8);
  await user.click(part.getAllByRole("button", { name: /^Pick/ })[0]);
  again();
  const [{ picked, offers }] = lastSaved();
  expect(picked).toBe(offers[4].key);
  await user.click(part.getByRole("button", { name: "Previous 4" }));
  expect(part.getByText("Looks 1–4 of 8")).toBeInTheDocument();
  await user.click(part.getByRole("button", { name: "Next 4" }));
  await user.click(screen.getByRole("button", { name: "Put my picks in the show" }));
  expect(inShow()).toBe(offers[4].effect);
});

it("mixes two effects, both on the beat, the second on a layer of its own", async () => {
  const { user, view, part } = await open();
  await user.click(part.getAllByRole("button", { name: /^Pick/ })[0]);
  const { offers } = lastSaved()[0];
  const mix = offers.findIndex((o) => o.effect.includes(" + "));
  await user.click(part.getByRole("button", { name: `Pick ${"ABCD"[mix]}` }));
  view.rerender(<VersionsButton songId="s" title="Song" />);
  await user.click(screen.getByRole("button", { name: "Put my picks in the show" }));
  expect(inShow()).toBe(offers[mix].effect);
  const both = Object.values(useWavesurferStore.getState().ledRegions);
  expect(both.map((r) => [r.layer ?? 0, r.effect.period, r.startMs, r.endMs])).toEqual([
    [0, 1, 0, 8000],
    [1, 1, 0, 8000]
  ]);
});

it("offers no mix where hits take the layers", async () => {
  const { a } = useWavesurferStore.getState().ledRegions;
  const white = {
    ...a.effect,
    col: [
      [255, 255, 255],
      [0, 0, 0],
      [0, 0, 0]
    ]
  };
  const hit = (id: string, layer: number) => ({ ...a, id, layer, label: "Hit", effect: white });
  useWavesurferStore
    .getState()
    .setLedRegions({ a, b: hit("b", 1), c: hit("c", 2) } as Record<string, Region>);
  const { user, part } = await open();
  await user.click(part.getAllByRole("button", { name: /^Pick/ })[0]);
  expect(lastSaved()[0].offers.some((o) => o.effect.includes(" + "))).toBe(false);
});

it("none of these with a note: kept, copied for Claude, the show stays", async () => {
  const { user, view, part } = await open();
  await user.click(part.getByRole("button", { name: "None of these" }));
  await user.type(part.getByRole("textbox"), "too busy");
  view.rerender(<VersionsButton songId="s" title="Song" />);
  expect(lastSaved()).toMatchObject([{ regionId: "a", picked: "none" }]);
  expect(screen.getByRole("button", { name: "Put my picks in the show" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Copy for Claude" }));
  const text = await navigator.clipboard.readText();
  expect(text).toContain("Picked: none of these");
  expect(text).toContain("Note: too busy");
});

it("plays a part in a loop, stops it when closed", async () => {
  const { user, part } = await open();
  await user.click(part.getByRole("button", { name: "Play" }));
  expect(useWavesurferStore.getState().loopRegionId).toBe("a");
  expect(part.getByRole("button", { name: "Stop" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(useWavesurferStore.getState().loopRegionId).toBeNull();
});

it("approves at the end, with the picks put in the show first", async () => {
  const { user, view, part } = await open();
  await user.click(part.getAllByRole("button", { name: /^Pick/ })[0]);
  const { offers } = lastSaved()[0];
  const other = offers.findIndex((o) => o.effect !== "Fest Meteor");
  await user.click(part.getByRole("button", { name: `Pick ${"ABCD"[other]}` }));
  view.rerender(<VersionsButton songId="s" title="Song" />);
  await user.click(screen.getByRole("button", { name: "Approve" }));
  expect(inShow()).toBe(offers[other].effect);
  expect(approve).toHaveBeenCalledExactlyOnceWith({ songId: "s", review: "approved" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("an approved show offers no versions, only to take the approval back", async () => {
  state.review = "approved";
  const user = userEvent.setup();
  render(<VersionsButton songId="s" title="Song" />);
  await user.click(screen.getByRole("button", { name: "Approved" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByRole("button", { name: /^Pick/ })).toBeNull();
  await user.click(dialog.getByRole("button", { name: "Approved" }));
  expect(approve).toHaveBeenCalledExactlyOnceWith({ songId: "s", review: null });
});

it("can approve a show with nothing to pick from", async () => {
  useWavesurferStore.setState({ tempo: null });
  const user = userEvent.setup();
  render(<VersionsButton songId="s" title="Song" />);
  await user.click(screen.getByRole("button", { name: "Pick looks" }));
  await user.click(screen.getByRole("button", { name: "Approve" }));
  expect(approve).toHaveBeenCalledOnce();
});

it("shows the notes written before Review went, and keeps changed ones", async () => {
  localStorage.setItem(
    "ledroom.review.t",
    JSON.stringify({ seen: ["a"], notes: { a: "too dark" }, overall: "good colors" })
  );
  const { user, view, part } = await open("t");
  expect(part.getByRole("textbox")).toHaveValue("too dark");
  await user.type(part.getByRole("textbox"), "!");
  view.unmount();
  expect(JSON.parse(localStorage.getItem("ledroom.review.t")!)).toMatchObject({
    notes: { a: "too dark!" },
    overall: "good colors"
  });
});

it("is not there while a plain-color arrangement is checked, and is once that is OK", () => {
  const { a } = useWavesurferStore.getState().ledRegions;
  const button = () => screen.queryByRole("button", { name: "Pick looks" });
  const show = (fx: number, arrangementOk: boolean) => {
    cleanup();
    state.arrangementOk = arrangementOk;
    useWavesurferStore.getState().setLedRegions({ a: { ...a, effect: { ...a.effect, fx } } });
    render(<VersionsButton songId="s" title="Song" />);
  };
  state.generated = { why: { a: "arrangement only: drop, rekordbox phrase Chorus" } };
  show(0, false);
  expect(button()).toBeNull();
  show(0, true);
  expect(button()).toBeInTheDocument();
  show(1, false); // the DJ's effects are on it already
  expect(button()).toBeInTheDocument();
  state.generated = { why: { a: "drop" } };
  show(0, false);
  expect(button()).toBeInTheDocument();
});
