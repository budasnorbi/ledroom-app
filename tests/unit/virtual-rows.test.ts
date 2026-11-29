import { visibleWindow } from "@render/utils/use-virtual-rows";
import { describe, expect, it } from "vitest";

describe("visibleWindow (which rows of a long list to render)", () => {
  it("renders the rows in view plus the overscan, spacers for the rest", () => {
    // 1000 rows of 40 px, a 400 px viewport scrolled to row 100
    expect(visibleWindow(1000, 40, 4000, 400, 5)).toEqual({
      start: 95,
      end: 115,
      padTop: 95 * 40,
      padBottom: (1000 - 115) * 40
    });
  });

  it("clamps at the top and the bottom", () => {
    expect(visibleWindow(1000, 40, 0, 400, 5)).toMatchObject({ start: 0, end: 15, padTop: 0 });
    expect(visibleWindow(1000, 40, 40 * 995, 400, 5)).toMatchObject({
      start: 990,
      end: 1000,
      padBottom: 0
    });
  });

  it("copes with a list shorter than the screen, and an empty one", () => {
    expect(visibleWindow(3, 40, 0, 400, 5)).toEqual({ start: 0, end: 3, padTop: 0, padBottom: 0 });
    expect(visibleWindow(0, 40, 0, 400, 5)).toEqual({ start: 0, end: 0, padTop: 0, padBottom: 0 });
  });

  it("stays inside the list when it shrank under the scroll position", () => {
    const w = visibleWindow(10, 40, 40 * 500, 400, 5);
    expect(w.start).toBeGreaterThanOrEqual(0);
    expect(w.end).toBe(10);
    expect(w.start).toBeLessThanOrEqual(w.end);
    expect(w.padBottom).toBe(0);
  });

  it("assumes a screenful before the viewport has a height", () => {
    expect(visibleWindow(1000, 40, 0, 0, 5)).toMatchObject({ start: 0, end: 35 });
  });
});
