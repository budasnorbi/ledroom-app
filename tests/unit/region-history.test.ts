import type { Region } from "@backend/nest/features/led/led.types";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import {
  redo,
  resetHistory,
  setHistoryApplier,
  stopHistory,
  undo,
  undoOfLast,
  unrecorded
} from "@render/utils/region-history";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SETTLE_MS = 400;

const region = (id: string, startMs: number): Region =>
  ({
    id,
    songId: "s",
    label: id,
    startMs,
    endMs: startMs + 1000
  }) as Region;

const store = () => useWavesurferStore.getState();
const starts = () => Object.values(store().ledRegions).map((r) => r.startMs);

describe("region undo / redo", () => {
  const applier = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    store().setLedRegions({ a: region("a", 0) });
    setHistoryApplier(applier);
    resetHistory();
  });
  afterEach(() => {
    stopHistory();
    setHistoryApplier(null);
    vi.useRealTimers();
  });

  it("undoes and redoes a change", () => {
    store().setLedRegions({ a: region("a", 500) });
    vi.advanceTimersByTime(SETTLE_MS);
    undo();
    expect(starts()).toEqual([0]);
    redo();
    expect(starts()).toEqual([500]);
  });

  it("makes no step of a drag put back where it was, and keeps the redo", () => {
    store().setLedRegions({ a: region("a", 500) });
    vi.advanceTimersByTime(SETTLE_MS);
    undo();
    for (const t of [100, 0]) store().setLedRegions({ a: region("a", t) });
    vi.advanceTimersByTime(SETTLE_MS);
    redo();
    expect(starts()).toEqual([500]);
  });

  it("merges a burst of changes (a drag) into one step", () => {
    for (const t of [100, 200, 300]) {
      store().setLedRegions({ a: region("a", t) });
      vi.advanceTimersByTime(50);
    }
    vi.advanceTimersByTime(SETTLE_MS);
    undo();
    expect(starts()).toEqual([0]);
  });

  it("keeps a delete and a quick drag right after it as two steps", async () => {
    store().setLedRegions({ a: region("a", 0), b: region("b", 2000) });
    vi.advanceTimersByTime(SETTLE_MS);
    store().setLedRegions({ a: region("a", 0) });
    await Promise.resolve();
    vi.advanceTimersByTime(100);
    store().setLedRegions({ a: region("a", 600) });
    vi.advanceTimersByTime(SETTLE_MS);
    undo();
    expect(starts()).toEqual([0]);
    undo();
    expect(starts()).toEqual([0, 2000]);
    undo();
    expect(starts()).toEqual([0]);
  });

  it("makes one step of regions removed one by one in the same task (group delete)", async () => {
    store().setLedRegions({ a: region("a", 0), b: region("b", 2000), c: region("c", 4000) });
    await Promise.resolve();
    store().removeLedRegion("b");
    store().removeLedRegion("c");
    await Promise.resolve();
    undo();
    expect(starts()).toEqual([0, 2000, 4000]);
  });

  it("a toast's undo takes back its own change only", () => {
    store().setLedRegions({ a: region("a", 100) });
    const first = undoOfLast();
    store().setLedRegions({ a: region("a", 200) });
    expect(first()).toBe(false);
    expect(starts()).toEqual([200]);
    undo();
    expect(first()).toBe(true);
    expect(starts()).toEqual([0]);
  });

  it("a toast's undo leaves an edit made after Ctrl+Z alone", () => {
    store().setLedRegions({ a: region("a", 100) });
    const old = undoOfLast();
    undo();
    store().setLedRegions({ a: region("a", 700) });
    expect(old()).toBe(false);
    expect(starts()).toEqual([700]);
  });

  it("regions read again from the database are no undo step", () => {
    store().setLedRegions({ a: region("a", 100) });
    unrecorded(() => store().setLedRegions({ a: region("a", 100) }));
    undo();
    expect(starts()).toEqual([0]);
  });

  it("doesn't bring a closed song's regions into the next one", () => {
    store().setLedRegions({ a: region("a", 100) });
    vi.advanceTimersByTime(SETTLE_MS);
    stopHistory();
    store().setLedRegions({});
    undo();
    expect(starts()).toEqual([]);
  });

  it("a removed region leaves the selection", () => {
    store().setLedRegions({ a: region("a", 0), b: region("b", 2000) });
    store().setSelection(null, ["a", "b"]);
    store().removeLedRegion("a");
    expect(store().selectedIds).toEqual(["b"]);
    store().setLedRegions({});
    expect(store().selectedIds).toEqual([]);
  });

  it("undoes a change still settling", () => {
    store().setLedRegions({ a: region("a", 700) });
    undo();
    expect(starts()).toEqual([0]);
  });

  it("hands each step to the applier (backend save, waveform)", () => {
    const before = store().ledRegions;
    store().setLedRegions({});
    vi.advanceTimersByTime(SETTLE_MS);
    undo();
    expect(applier).toHaveBeenCalledWith({}, before, false);
  });

  it("drops the redo steps after a new change", () => {
    store().setLedRegions({ a: region("a", 500) });
    vi.advanceTimersByTime(SETTLE_MS);
    undo();
    store().setLedRegions({ a: region("a", 900) });
    vi.advanceTimersByTime(SETTLE_MS);
    redo();
    expect(starts()).toEqual([900]);
  });

  it("does nothing with an empty history or while stopped", () => {
    undo();
    expect(starts()).toEqual([0]);
    stopHistory();
    store().setLedRegions({ a: region("a", 300) });
    vi.advanceTimersByTime(SETTLE_MS);
    undo();
    expect(starts()).toEqual([300]);
  });
});
