import { navIndex, scrollRowIntoView, trackListKeys } from "@render/utils/list-nav";
import type { KeyboardEvent } from "react";
import { describe, expect, it, vi } from "vitest";

describe("navIndex (moving through a track list with the keys)", () => {
  it("steps with the arrows and stops at the ends", () => {
    expect(navIndex("ArrowDown", 2, 5)).toBe(3);
    expect(navIndex("ArrowUp", 2, 5)).toBe(1);
    expect(navIndex("ArrowDown", 4, 5)).toBe(4);
    expect(navIndex("ArrowUp", 0, 5)).toBe(0);
  });

  it("starts at the top (↓) or the bottom (↑) when nothing is picked in the list", () => {
    expect(navIndex("ArrowDown", -1, 5)).toBe(0);
    expect(navIndex("ArrowUp", -1, 5)).toBe(4);
  });

  it("jumps with Home / End and pages", () => {
    expect(navIndex("Home", 3, 50)).toBe(0);
    expect(navIndex("End", 3, 50)).toBe(49);
    expect(navIndex("PageDown", 3, 50)).toBe(13);
    expect(navIndex("PageDown", 45, 50)).toBe(49);
    expect(navIndex("PageUp", 3, 50)).toBe(0);
    expect(navIndex("PageDown", 3, 50, 5)).toBe(8);
  });

  it("ignores other keys and empty lists", () => {
    expect(navIndex("a", 1, 5)).toBeNull();
    expect(navIndex("ArrowDown", -1, 0)).toBeNull();
  });
});

const key = (k: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ key: k, preventDefault: vi.fn(), ...mods }) as unknown as KeyboardEvent<HTMLElement>;

describe("trackListKeys", () => {
  const setup = (selectedId: string | null) => {
    const opts = {
      ids: ["a", "b", "c"],
      selectedId,
      onSelect: vi.fn(),
      onEnter: vi.fn(),
      scrollTo: vi.fn()
    };
    return { opts, onKeyDown: trackListKeys(opts) };
  };

  it("picks the next track and brings it into view", () => {
    const { opts, onKeyDown } = setup("a");
    const e = key("ArrowDown");
    onKeyDown(e);
    expect(opts.onSelect).toHaveBeenCalledWith("b");
    expect(opts.scrollTo).toHaveBeenCalledWith(1);
    expect(e.preventDefault).toHaveBeenCalled(); // the list doesn't also scroll by itself
  });

  it("doesn't pick again at the end of the list", () => {
    const { opts, onKeyDown } = setup("c");
    onKeyDown(key("ArrowDown"));
    expect(opts.onSelect).not.toHaveBeenCalled();
  });

  it("Enter acts on the picked track, only when one is picked", () => {
    const { opts, onKeyDown } = setup("b");
    onKeyDown(key("Enter"));
    expect(opts.onEnter).toHaveBeenCalledWith("b");
    const none = setup("elsewhere");
    none.onKeyDown(key("Enter"));
    expect(none.opts.onEnter).not.toHaveBeenCalled();
  });

  it("leaves shortcuts with modifiers and other keys alone", () => {
    const { opts, onKeyDown } = setup("a");
    const e = key("ArrowDown", { ctrlKey: true });
    onKeyDown(e);
    onKeyDown(key("x"));
    expect(opts.onSelect).not.toHaveBeenCalled();
    expect(e.preventDefault).not.toHaveBeenCalled();
  });
});

describe("scrollRowIntoView", () => {
  const list = (scrollTop: number) => ({ scrollTop, clientHeight: 200 }) as HTMLElement;

  it("scrolls up or down just enough, and not when the row shows", () => {
    const el = list(400);
    scrollRowIntoView(el, 5, 44); // row at 220-264: above the view
    expect(el.scrollTop).toBe(220);
    scrollRowIntoView(el, 12, 44); // row at 528-572: below the view
    expect(el.scrollTop).toBe(572 - 200);
    scrollRowIntoView(el, 10, 44); // row at 440-484: in view
    expect(el.scrollTop).toBe(372);
  });
});
