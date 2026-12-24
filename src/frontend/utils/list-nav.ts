import type { KeyboardEvent } from "react";

/** Marks a track list whose keys (↑/↓, Enter) are handled by the list, not as typing. */
export const TRACK_LIST_ATTR = "data-track-list";

/**
 * The item a navigation key moves to in a list of `count` items from `current`
 * (-1: nothing picked yet). ↓ / ↑ step (stopping at the ends), Home / End jump,
 * Page Down / Up move `page` items. Null for any other key or an empty list.
 */
export function navIndex(key: string, current: number, count: number, page = 10): number | null {
  if (count === 0) return null;
  const last = count - 1;
  switch (key) {
    case "ArrowDown":
      return current < 0 ? 0 : Math.min(last, current + 1);
    case "ArrowUp":
      return current < 0 ? last : Math.max(0, current - 1);
    case "Home":
      return 0;
    case "End":
      return last;
    case "PageDown":
      return current < 0 ? 0 : Math.min(last, current + page);
    case "PageUp":
      return current < 0 ? 0 : Math.max(0, current - page);
    default:
      return null;
  }
}

/** The DOM id of a track's row in a list (for aria-activedescendant). */
export const rowId = (list: string, trackId: string) => `${list}-row-${trackId}`;

/**
 * Keyboard handling of a focused track list: the arrows (Home / End / Page keys)
 * pick the next track, which the player then starts from hot cue B; Enter runs
 * `onEnter` on the picked one (e.g. add it to the set). `scrollTo` brings a row
 * into view, also one a virtualized list hasn't rendered.
 */
export function trackListKeys(opts: {
  ids: string[];
  selectedId: string | null;
  /** The picked row, where a track can be in the list twice (else its first row counts). */
  selectedIndex?: number;
  onSelect: (id: string) => void;
  onEnter?: (id: string) => void;
  scrollTo: (index: number) => void;
  page?: number;
}) {
  return (e: KeyboardEvent<HTMLElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const current =
      opts.selectedIndex ?? (opts.selectedId ? opts.ids.indexOf(opts.selectedId) : -1);
    if (e.key === "Enter") {
      // on a button in a row: that button's own click
      if (e.target !== e.currentTarget) return;
      if (current >= 0 && opts.onEnter) {
        e.preventDefault();
        opts.onEnter(opts.ids[current]);
      }
      return;
    }
    const next = navIndex(e.key, current, opts.ids.length, opts.page);
    if (next === null) return;
    e.preventDefault();
    opts.scrollTo(next);
    if (next !== current) opts.onSelect(opts.ids[next]);
  };
}

/** Scrolls a list so the row at `index` (fixed `rowHeight`) is fully in view. */
export function scrollRowIntoView(el: HTMLElement | null, index: number, rowHeight: number) {
  if (!el) return;
  const top = index * rowHeight;
  const bottom = top + rowHeight;
  if (top < el.scrollTop) el.scrollTop = top;
  else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
}

/** Keys a track list moves by: they follow the last list used, wherever focus went. */
const LIST_MOVE_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown"]);

/** Whether a key press belongs to the control it happened in (text, slider, menu, dialog…). */
const ownsArrows = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName) ||
    !!target.closest(
      '[role="slider"], [role="combobox"], [role="listbox"], [role="menu"], [role="textbox"], ' +
        '[role="radiogroup"], [role="toolbar"], [role="dialog"], [role="alertdialog"]'
    ));

/**
 * Keeps ↑ / ↓ (and Page Up / Down) on the last track list used after focus moved
 * on, e.g. to a hot cue button or the play button: the key goes to that list, so
 * stepping through tracks goes on. Keys that a focused control uses itself (text,
 * sliders, dropdowns, button groups, dialogs) stay with it. Returns a cleanup.
 */
export function keepListKeys(root: Document = document): () => void {
  let lastList: HTMLElement | null = null;
  const onFocusIn = (e: FocusEvent) => {
    const list = (e.target as HTMLElement | null)?.closest?.<HTMLElement>(`[${TRACK_LIST_ATTR}]`);
    if (list) lastList = list;
  };
  const onKeyDown = (e: globalThis.KeyboardEvent) => {
    if (!LIST_MOVE_KEYS.has(e.key) || e.defaultPrevented) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!lastList?.isConnected || ownsArrows(e.target)) return;
    e.preventDefault();
    lastList.focus({ preventScroll: true });
    lastList.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: e.key,
        code: e.code,
        shiftKey: e.shiftKey,
        bubbles: true
      })
    );
  };
  root.addEventListener("focusin", onFocusIn);
  root.defaultView?.addEventListener("keydown", onKeyDown);
  return () => {
    root.removeEventListener("focusin", onFocusIn);
    root.defaultView?.removeEventListener("keydown", onKeyDown);
  };
}

/** For buttons beside a track list: a mouse click doesn't take the focus off the list. */
export const keepFocus = (e: { preventDefault: () => void }) => e.preventDefault();
