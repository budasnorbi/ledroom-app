import type { Region } from "@backend/nest/features/led/led.types";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { StoredRegionSchema } from "@backend/nest/features/led/led.schemas";
import {
  copyParent,
  linkTarget,
  promoteChildren,
  resolveChild,
  resolveRegions,
  type SongGrid
} from "@backend/nest/features/led/region-links";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { beforeEach, describe, expect, it } from "vitest";

const region = (
  id: string,
  startMs: number,
  endMs: number,
  extra: Partial<Region> = {}
): Region => ({
  id,
  songId: "s",
  label: "Drop",
  startMs,
  endMs,
  effect: { ...DEFAULT_WLED_EFFECT, fx: 5 },
  ...extra
});

/** 120 bpm: a beat every 500 ms, bars from 0. */
const grid: SongGrid = {
  bpm: 120,
  beatTimesMs: Array.from({ length: 64 }, (_, i) => i * 500),
  firstBarMs: 0
};

const parent = region("p", 0, 4000, {
  label: "Big drop",
  effect: { ...DEFAULT_WLED_EFFECT, fx: 7, clock: true, period: 4, phase: 0 },
  automation: {
    ix: [
      { t: 0, v: 0, bend: 0 },
      { t: 3000, v: 255, bend: 0 }
    ]
  }
});
const child = {
  id: "c",
  songId: "s",
  startMs: 9000,
  endMs: 11000,
  layer: 1,
  parentId: "p"
};

describe("linked regions", () => {
  it("gives a child its parent's look, fitted to its own place", () => {
    const r = resolveChild(child, parent, grid);
    expect(r).toMatchObject({
      label: "Big drop",
      layer: 1,
      parentId: "p"
    });
    expect(r.effect.fx).toBe(7);
    // starts on beat 18 of a 4-beat cycle: half a cycle in
    expect(r.effect.phase).toBeCloseTo(0.5);
    // curves cut to the child's 2000 ms
    expect(Math.max(...r.automation!.ix!.map((k) => k.t))).toBeLessThanOrEqual(2000);
  });

  it("fits a period that follows the region to the child's length", () => {
    const fitted = { ...parent, effect: { ...parent.effect, periodFit: 1, phase: undefined } };
    expect(resolveChild(child, fitted, grid).effect.period).toBeCloseTo(4); // 2000 ms at 120 bpm
  });

  it("resolves a song's children and reports the ones without a parent", () => {
    const { regions, orphans } = resolveRegions(
      [parent, child, { ...child, id: "x", parentId: "gone" }],
      grid
    );
    expect(regions.map((r) => r.id)).toEqual(["p", "c"]);
    expect(orphans).toEqual(["x"]);
  });

  it("links every copy to the original, a copy of a copy too", () => {
    expect(linkTarget(parent)).toBe("p");
    expect(linkTarget(resolveChild(child, parent, grid))).toBe("p");
  });

  it("lets the earliest copy take over when the original goes", () => {
    const a = resolveChild(child, parent, grid);
    const b = resolveChild({ ...child, id: "b", startMs: 5000, endMs: 7000 }, parent, grid);
    const [heir, rest] = promoteChildren([a, b], "p");
    expect(heir).toMatchObject({ id: "b", parentId: undefined, label: "Big drop" });
    expect(rest).toMatchObject({ id: "c", parentId: "b" });
  });

  it("lets the longest copy take over: a shorter one has only part of the curves", () => {
    const short = resolveChild({ ...child, id: "s", startMs: 0, endMs: 500 }, parent, grid);
    const long = resolveChild({ ...child, id: "l", startMs: 5000, endMs: 6000 }, parent, grid);
    expect(promoteChildren([short, long], "p")[0].id).toBe("l");
  });

  it("stores a child without a look", () => {
    const stored = StoredRegionSchema.parse(resolveChild(child, parent, grid));
    expect(stored).toEqual(child);
    const repo = new InMemoryTimelineRepository();
    repo.upsertRegion(resolveChild(child, parent, grid));
    expect(repo.getRegion("c")).toEqual(child);
    expect(StoredRegionSchema.parse({ ...parent, parentId: undefined })).toMatchObject({
      label: "Big drop"
    });
  });
});

describe("store", () => {
  beforeEach(() => {
    const store = useWavesurferStore.getState();
    store.setLedRegions({});
    store.setBpm(120);
    store.setBeatTimesMs(grid.beatTimesMs, [0]);
  });

  it("keeps children in step with an edited parent", () => {
    const store = useWavesurferStore.getState();
    store.setLedRegions({ p: parent, c: resolveChild(child, parent, grid) });
    store.setLedRegion({ ...parent, label: "Bigger drop", effect: { ...parent.effect, fx: 9 } });
    const c = useWavesurferStore.getState().ledRegions.c;
    expect(c).toMatchObject({ label: "Bigger drop", parentId: "p" });
    expect(c.effect.fx).toBe(9);
  });

  it("re-fits a moved child to its new place", () => {
    const store = useWavesurferStore.getState();
    store.setLedRegions({ p: parent, c: resolveChild(child, parent, grid) });
    const moved = { ...useWavesurferStore.getState().ledRegions.c, startMs: 10000, endMs: 12000 };
    store.setLedRegion(moved);
    expect(useWavesurferStore.getState().ledRegions.c.effect.phase).toBeCloseTo(0); // beat 20
  });
});

describe("copyParent (what a new copy links to)", () => {
  const original = region("a", 0, 4000);
  const child = region("b", 4000, 8000, { parentId: "a" });

  it("links a copy of an original to it", () => {
    expect(copyParent(original, { a: original })).toBe("a");
  });

  it("links a copy of a copy to the original, not to the copy", () => {
    expect(copyParent(child, { a: original, b: child })).toBe("a");
  });

  it("leaves the copy independent when the original was deleted since it was copied", () => {
    // pasted from the clipboard after the delete: a link to nothing would lose its look
    expect(copyParent(original, {})).toBeUndefined();
    expect(copyParent(child, { b: child })).toBeUndefined();
  });

  it("does not link to a region that became a copy itself", () => {
    const demoted = { ...original, parentId: "c" };
    expect(copyParent(original, { a: demoted, c: region("c", 8000, 12000) })).toBeUndefined();
  });

  it("an independent copy is stored with its own look, a linked one survives a reload", () => {
    const repo = new InMemoryTimelineRepository();
    const pasted = { ...original, id: "p", parentId: copyParent(original, {}) };
    repo.upsertRegion(pasted);
    const { regions, orphans } = resolveRegions(repo.listRegions("s"), grid);
    expect(orphans).toEqual([]);
    expect(regions.map((r) => [r.id, r.effect.fx])).toEqual([["p", 5]]);
  });
});
