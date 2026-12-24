// @vitest-environment jsdom
import type { Region } from "@backend/nest/features/led/led.types";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { resetHistory, stopHistory, undo, undoOfEdit } from "@render/utils/region-history";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const at = (startMs: number) =>
  useWavesurferStore.getState().setLedRegions({ a: { id: "a", startMs } as Region });
const start = () => useWavesurferStore.getState().ledRegions.a.startMs;

beforeEach(() => {
  vi.useFakeTimers();
  at(0);
  resetHistory();
});
afterEach(() => {
  stopHistory();
  vi.useRealTimers();
});

it("keeps an edit apart from the drag that starts right after it", () => {
  at(100);
  vi.advanceTimersByTime(200);
  window.dispatchEvent(new Event("pointerdown"));
  vi.advanceTimersByTime(1000);
  at(200);
  window.dispatchEvent(new Event("pointerup"));
  vi.advanceTimersByTime(500);
  undo();
  expect(start()).toBe(100);
});

it("keeps a drag that pauses one undo step, and the edit after it another", () => {
  const field = document.body.appendChild(document.createElement("input"));
  field.focus();
  window.dispatchEvent(new Event("pointerdown"));
  field.blur(); // the press takes the focus from a name being typed
  at(100);
  vi.advanceTimersByTime(2000);
  at(200);
  window.dispatchEvent(new Event("pointerup"));
  vi.advanceTimersByTime(500);
  at(300);
  vi.advanceTimersByTime(500);
  undo();
  expect(start()).toBe(200);
  undo();
  expect(start()).toBe(0);
});

it("a toast's undo takes back its own edit with the rest of that drag, never a later one", () => {
  at(100);
  const undoIt = undoOfEdit();
  at(150); // the same slider drag
  vi.advanceTimersByTime(500);
  expect(undoIt()).toBe(true);
  expect(start()).toBe(0);

  at(200);
  const late = undoOfEdit();
  vi.advanceTimersByTime(500);
  at(300);
  expect(late()).toBe(false);
  expect(start()).toBe(300);

  // its own edit already undone, then another made from the same regions
  const gone = undoOfEdit();
  at(400);
  const undone = undoOfEdit();
  vi.advanceTimersByTime(500);
  undo();
  at(500);
  vi.advanceTimersByTime(500);
  expect(gone()).toBe(false);
  expect(undone()).toBe(false);
  expect(start()).toBe(500);
});
