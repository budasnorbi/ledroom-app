import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { useWavesurferStore } from "../store/wavesurfer.store";

/**
 * Undo / redo of the loaded song's regions (create, delete, move, resize, effect,
 * name, curves …). Every change of the regions in the store is recorded, so no
 * edit path has to report itself; changes in quick succession (a drag, a slider)
 * become one step once the regions have been still for SETTLE_MS and no mouse button
 * is held (a drag that pauses is still one drag).
 */
type Snapshot = Record<string, LedRegion>;

/** Changes closer together than this (ms) form one undo step. */
const SETTLE_MS = 400;
/** Undo steps kept. */
const LIMIT = 100;

let past: Snapshot[] = [];
let future: Snapshot[] = [];
/** How many undos there were: a toast's undo tells by it that its step was taken back already. */
let undos = 0;
/** Regions before the change in progress (null = nothing in progress). */
let pending: Snapshot | null = null;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
/** Recording is off until a song's regions are loaded, and while undo/redo applies. */
let recording = false;
/** A step that adds or removes regions is open until the current task ends. */
let idsStep = false;
/** Called after each step of the user's own edits (not undo / redo or replaced regions). */
const editListeners = new Set<() => void>();
/** Applies a step outside the store: saves it and updates the waveform (set by the player). */
let applier: ((from: Snapshot, to: Snapshot, stored: boolean) => void) | null = null;

useWavesurferStore.subscribe((state, prev) => {
  if (!recording || state.ledRegions === prev.ledRegions) return;
  if (!sameIds(state.ledRegions, prev.ledRegions) && !idsStep) {
    // Regions added or removed (create, delete, paste): a step of their own, never
    // merged with a drag or edit right before or after it. Everything changed in
    // the same task (a group delete or paste) still makes one step.
    commit();
    idsStep = true;
    queueMicrotask(() => {
      idsStep = false;
      commit();
    });
  }
  pending ??= prev.ledRegions;
  settle();
});

/** Whether a mouse button (or finger) is down. */
let held = false;
export const isHeld = () => held;
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => (held = true), true);
  const release = () => {
    const during = held;
    held = false;
    if (during && pending) settle();
  };
  for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, release, true);
  // a release outside the window may never arrive (not capturing: a field losing focus as
  // the drag starts is no release)
  window.addEventListener("blur", release);
}

function settle(): void {
  clearTimeout(settleTimer);
  // only a change made during the press waits for its release: one from before is its own step
  const during = held;
  settleTimer = setTimeout(() => !(during && held) && commit(), SETTLE_MS);
}

/** Whether the user is editing right now: the last change may not be saved yet. */
export const isEditing = () => pending !== null;

/** Whether a song's regions are loaded: before that, edits are not kept. */
export const isRecording = () => recording;

function sameIds(a: Snapshot, b: Snapshot): boolean {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every((id) => id in b);
}

/** Same regions with the same data (untouched ones are the same object). */
const sameRegions = (a: Snapshot, b: Snapshot): boolean =>
  sameIds(a, b) &&
  Object.keys(a).every((id) => a[id] === b[id] || JSON.stringify(a[id]) === JSON.stringify(b[id]));

/**
 * `change` as an undo step of its own, never merged with edits right before or after
 * it: for discrete actions (a button), unlike drags and sliders.
 */
export function asOwnStep(change: () => void): void {
  commit();
  change();
  commit();
}

/** `change` that isn't the user's (regions read again from the database): no undo step. */
export function unrecorded(change: () => void): void {
  commit();
  const was = recording;
  recording = false;
  change();
  recording = was;
}

/** Close the change in progress as one undo step. */
function commit(): void {
  clearTimeout(settleTimer);
  if (!pending) return;
  const before = pending;
  pending = null;
  // a drag put back (or refused) ends where it began: its undo would seem to do nothing
  if (sameRegions(before, useWavesurferStore.getState().ledRegions)) return;
  past.push(before);
  if (past.length > LIMIT) past.shift();
  future = [];
  for (const listener of editListeners) listener();
}

/** Listen for the user's own edits of the regions; returns the unsubscribe. */
export function onUserEdit(listener: () => void): () => void {
  editListeners.add(listener);
  return () => editListeners.delete(listener);
}

function apply(to: Snapshot, stored = false): void {
  const store = useWavesurferStore.getState();
  const from = store.ledRegions;
  recording = false;
  store.setLedRegions(to);
  applier?.(from, to, stored);
  recording = true;
}

export function undo(): void {
  commit();
  const to = past.pop();
  if (!to) return;
  undos++;
  future.push(useWavesurferStore.getState().ledRegions);
  apply(to);
}

/**
 * Undo of the change just made, for its toast: false, and nothing undone, once
 * other edits came after it (undo() would take back the last of those instead).
 */
export function undoOfLast(): () => boolean {
  commit();
  const step = past.at(-1);
  const after = useWavesurferStore.getState().ledRegions;
  return () => {
    commit();
    if (!step || past.at(-1) !== step) return false;
    // undone with Ctrl+Z, then edited: the step on top starts from the same regions
    if (useWavesurferStore.getState().ledRegions !== after) return false;
    undo();
    return true;
  };
}

/**
 * Undo of the edit in progress (the change just made and what still joins its step, e.g.
 * the rest of a slider drag), for its toast: false, and nothing undone, once another came after it.
 */
export function undoOfEdit(): () => boolean {
  const step = pending;
  const before = undos;
  return () => {
    commit();
    // undone with Ctrl+Z, then edited: the step on top starts from the same regions
    if (undos !== before) return false;
    if (!step || past.at(-1) !== step) return false;
    undo();
    return true;
  };
}

export function redo(): void {
  commit();
  const to = future.pop();
  if (!to) return;
  past.push(useWavesurferStore.getState().ledRegions);
  if (past.length > LIMIT) past.shift();
  apply(to);
}

/**
 * Replace all regions at once (e.g. a show from a file) as one undo step; `stored`: they
 * come from the database, only what they replace is removed there.
 */
export function replaceRegions(to: Snapshot, stored = false): void {
  commit();
  const from = useWavesurferStore.getState().ledRegions;
  // e.g. an accent picked that no region uses: its undo would do nothing, the redo steps would go
  if (sameRegions(from, to)) return;
  past.push(from);
  if (past.length > LIMIT) past.shift();
  future = [];
  apply(to, stored);
}

/** Start a fresh history (a song's regions were loaded) and record from now on. */
export function resetHistory(): void {
  clearTimeout(settleTimer);
  past = [];
  future = [];
  pending = null;
  recording = true;
}

/** Stop recording (the song is being unloaded). */
export function stopHistory(): void {
  clearTimeout(settleTimer);
  recording = false;
  pending = null;
  // the next song's regions aren't there yet: undoing now would bring this song's into it
  past = [];
  future = [];
}

export function setHistoryApplier(fn: typeof applier): void {
  applier = fn;
}
