import type { WledEffect } from "@backend/nest/features/led/led.types";
import { paletteLut, renderFest, type FestFrameInput } from "@render/utils/fest-render";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { describe, expect, it } from "vitest";

const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];

const effect = (over: Partial<WledEffect> = {}): WledEffect => ({
  fx: 0,
  sx: 128,
  ix: 128,
  c1: 0,
  c2: 0,
  c3: 0,
  o1: false,
  o2: false,
  o3: false,
  pal: 0,
  col: [WHITE, BLACK, BLACK] as WledEffect["col"],
  ...over
});

const frame = (over: Partial<FestFrameInput>): Uint8Array =>
  renderFest({
    name: "Fest Strobe",
    effect: effect(),
    len: 10,
    cycle: 0,
    frac: 0,
    palette: null,
    newCycle: false,
    ...over
  })!;

/** Red channel of pixel i. */
const level = (out: Uint8Array, i = 0) => out[i * 3];

describe("renderFest", () => {
  it("returns null for an unknown effect", () => {
    expect(frame({ name: "Fest Nope" } as Partial<FestFrameInput>)).toBeNull();
  });

  describe("Fest Strobe", () => {
    it("flashes at the start of the cycle and is dark after the duty", () => {
      const e = effect({ ix: 64 }); // ~25 % on
      expect(level(frame({ effect: e, frac: 0.1 }))).toBe(255);
      expect(level(frame({ effect: e, frac: 0.5 }))).toBe(0);
    });
    it("never skips a flash on a new cycle", () => {
      expect(level(frame({ effect: effect({ ix: 0 }), frac: 0.9, newCycle: true }))).toBe(255);
    });
    it("decays after the flash with c1", () => {
      const v = level(frame({ effect: effect({ ix: 0, c1: 255 }), frac: 0.5 }));
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(255);
    });
  });

  describe("Fest Ramp", () => {
    it("rises over the cycle, or falls with o2", () => {
      const at = (frac: number, o2 = false) =>
        level(frame({ name: "Fest Ramp", effect: effect({ o2 }), frac }));
      expect(at(0)).toBe(0);
      expect(at(0.5)).toBeGreaterThan(0);
      expect(at(0.99)).toBeGreaterThan(at(0.5));
      expect(at(0, true)).toBe(255);
    });
  });

  describe("Fest Random Zones", () => {
    const zones = 4; // c1 = 16: 2 + (16 >> 3)
    const len = 40;
    const litZone = (cycle: number) => {
      const out = frame({
        name: "Fest Random Zones",
        effect: effect({ c1: 16, ix: 0 }),
        len,
        cycle,
        frac: 0
      });
      const lit = new Set<number>();
      for (let i = 0; i < len; i++) if (level(out, i)) lit.add(Math.floor(i / (len / zones)));
      expect(lit.size).toBe(1);
      return [...lit][0];
    };
    const sequence = Array.from({ length: zones * 12 }, (_, c) => litZone(c));

    it("lights every zone once per run of `zones` cycles", () => {
      for (let b = 0; b < sequence.length; b += zones)
        expect([...sequence.slice(b, b + zones)].sort()).toEqual([0, 1, 2, 3]);
    });
    it("never lights the same zone twice in a row", () => {
      for (let c = 1; c < sequence.length; c++) expect(sequence[c]).not.toBe(sequence[c - 1]);
    });
  });
});

describe("paletteLut", () => {
  it("is null for palette 0 (effect color)", () => {
    expect(paletteLut(0, [[0, 1, 2, 3]], effect().col)).toBeNull();
  });
  it("interpolates gradient stops", () => {
    const lut = paletteLut(
      20,
      [
        [0, 0, 0, 0],
        [255, 255, 0, 0]
      ],
      effect().col
    )!;
    expect(lut.length).toBe(256 * 3);
    expect([lut[0], lut[1], lut[2]]).toEqual([0, 0, 0]);
    expect(lut[120 * 3]).toBeCloseTo(128, -1);
    // the 16th entry is the last color; from there it runs back to the first, as on the device
    expect(lut[240 * 3]).toBe(255);
    expect(lut[248 * 3]).toBeCloseTo(128, -1);
  });
  it("uses the segment colors for color-slot keywords", () => {
    const col = [
      [10, 0, 0],
      [0, 20, 0],
      [0, 0, 30]
    ] as WledEffect["col"];
    const lut = paletteLut(3, ["c1", "c3"], col)!;
    expect([lut[0], lut[1], lut[2]]).toEqual([10, 0, 0]);
    expect([lut[720], lut[721], lut[722]]).toEqual([0, 0, 30]);
  });
});

describe("new Fest effects", () => {
  const fx = (over: Partial<WledEffect> = {}): WledEffect => ({
    ...DEFAULT_WLED_EFFECT,
    col: [
      [255, 0, 0],
      [0, 0, 0],
      [0, 0, 255]
    ],
    ...over
  });
  const frame = (name: string, effect: WledEffect, cycle: number, frac: number, len = 20) =>
    renderFest({ name, effect, len, cycle, frac, palette: null, newCycle: false })!;
  const lit = (rgb: Uint8Array) =>
    Array.from(
      { length: rgb.length / 3 },
      (_, i) => rgb[i * 3] + rgb[i * 3 + 1] + rgb[i * 3 + 2] > 0
    );

  it("Comet lands on the far end at the cycle end", () => {
    const e = fx({ ix: 0, c1: 0, c2: 0 });
    expect(lit(frame("Fest Comet", e, 0, 0.5)).indexOf(true)).toBe(9);
    expect(lit(frame("Fest Comet", e, 0, 0.999)).lastIndexOf(true)).toBe(19);
  });

  it("Laser beams run from opposite ends in their own colors", () => {
    // a head runs 20 + 1 px per cycle: at 2/21 each head is exactly 2 px into its path
    const f = frame("Fest Laser", fx({ ix: 0, c1: 0 }), 0, 2 / 21);
    expect(f[1 * 3]).toBe(255); // beam A (red) near the start
    expect(f[18 * 3 + 2]).toBe(255); // beam B (blue) near the end
  });

  it("anti-aliases a beam between pixels", () => {
    // head 2.1 px in: pixel 1 is 90 % covered, pixel 2 the other 10 %
    const f = frame("Fest Laser", fx({ ix: 0, c1: 0 }), 0, 2.1 / 21);
    expect(f[1 * 3]).toBeCloseTo(0.9 * 255, -1);
    expect(f[2 * 3]).toBeCloseTo(0.1 * 255, -1);
  });

  it("Stack Strobe doubles its zones every few flashes and alternates them", () => {
    const e = fx({ ix: 255, c1: 0, c2: 255 }); // one flash per level
    expect(lit(frame("Fest Stack Strobe", e, 0, 0)).every(Boolean)).toBe(true);
    const two = lit(frame("Fest Stack Strobe", e, 1, 0));
    expect(two.slice(0, 10).every(Boolean) !== two.slice(10).every(Boolean)).toBe(true);
  });

  it("Odd Even swaps groups every cycle", () => {
    const e = fx({ ix: 0, c1: 0 }); // groups of 1 px
    const a = lit(frame("Fest Odd Even", e, 0, 0.5));
    const b = lit(frame("Fest Odd Even", e, 1, 0.5));
    expect(a.every((v, i) => v !== b[i])).toBe(true);
  });

  it("Twinkle and Ripple repeat exactly for the same cycle position", () => {
    for (const name of ["Fest Twinkle", "Fest Ripple"]) {
      expect(frame(name, fx({ ix: 200, c1: 128 }), 7, 0.3)).toEqual(
        frame(name, fx({ ix: 200, c1: 128 }), 7, 0.3)
      );
    }
  });
});

describe("in-place Fest effects", () => {
  const RED = [255, 0, 0];
  const BLUE = [0, 0, 255];
  const fx = (over: Partial<WledEffect> = {}): WledEffect => ({
    ...DEFAULT_WLED_EFFECT,
    col: [RED, [0, 0, 0], BLUE] as WledEffect["col"],
    ...over
  });
  const frame = (name: string, effect: WledEffect, cycle: number, frac: number, len = 20) =>
    renderFest({ name, effect, len, cycle, frac, palette: null, newCycle: false })!;
  const px = (rgb: Uint8Array, i: number) => Array.from(rgb.slice(i * 3, i * 3 + 3));

  it("Gradient runs from color 1 to color 3 and stays still without drift", () => {
    const e = fx({ ix: 0, c1: 0, c2: 0 });
    const a = frame("Fest Gradient", e, 3, 0.2);
    expect(a[0]).toBeGreaterThan(a[2]); // red end
    expect(a[19 * 3 + 2]).toBeGreaterThan(a[19 * 3]); // blue end
    expect(frame("Fest Gradient", e, 9, 0.7)).toEqual(a);
  });

  it("Gradient drift wraps seamlessly after 1024 cycles", () => {
    const e = fx({ ix: 40 });
    expect(frame("Fest Gradient", e, 1023, 0.9999)).toEqual(frame("Fest Gradient", e, 1024, 0));
  });

  it("Glow lights every pixel alike and dims in the middle of the breath", () => {
    const e = fx({ ix: 255, c1: 0, c2: 0 });
    const full = frame("Fest Glow", e, 0, 0);
    const mid = frame("Fest Glow", e, 0, 0.5);
    expect(px(full, 0)).toEqual(RED);
    expect(px(full, 7)).toEqual(RED);
    expect(mid[0]).toBe(0);
  });

  it("Hit Hold flashes in color 3, then holds color 1 dimmer", () => {
    const e = fx({ ix: 64, c1: 128, c2: 0 });
    expect(px(frame("Fest Hit Hold", e, 0, 0.1), 0)).toEqual(BLUE);
    expect(px(frame("Fest Hit Hold", e, 0, 0.6), 0)).toEqual([128, 0, 0]);
  });

  it("Accent hits full in color 3 on every Nth cycle only", () => {
    const e = fx({ ix: 0, c1: 128, c3: 4 }); // linear decay
    expect(px(frame("Fest Accent", e, 4, 0), 0)).toEqual(BLUE);
    expect(px(frame("Fest Accent", e, 5, 0), 0)).toEqual([128, 0, 0]);
    expect(px(frame("Fest Accent", e, -4, 0), 0)).toEqual(BLUE);
  });

  it("Sparkle Base keeps the base lit and sparkles some pixels in color 3", () => {
    const e = fx({ ix: 255, c1: 255, c2: 128 });
    const out = frame("Fest Sparkle Base", e, 2, 0.5, 60);
    const pixels = Array.from({ length: 60 }, (_, i) => px(out, i));
    expect(pixels.every((p) => p[0] > 0 || p[2] > 0)).toBe(true);
    expect(pixels.some((p) => p[2] > 0)).toBe(true);
    expect(pixels.some((p) => p[2] === 0)).toBe(true);
  });

  it("Shimmer flows on without a jump at the noise wrap", () => {
    const e = fx({ ix: 200, c1: 64 });
    const a = frame("Fest Shimmer", e, 127, 0.9999);
    const b = frame("Fest Shimmer", e, 128, 0);
    a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThanOrEqual(1));
  });

  it("Gradient Flip swaps the sides every cycle", () => {
    const e = fx({ ix: 255, c1: 0 });
    const a = frame("Fest Gradient Flip", e, 0, 0.5);
    const b = frame("Fest Gradient Flip", e, 1, 0.5);
    expect(px(a, 0)).toEqual(RED);
    expect(px(a, 19)).toEqual(BLUE);
    expect(px(b, 0)).toEqual(BLUE);
    expect(px(b, 19)).toEqual(RED);
  });

  it("Gradient Flip crossfades from the last cycle's sides", () => {
    const e = fx({ ix: 255, c1: 128 }); // half a cycle
    expect(px(frame("Fest Gradient Flip", e, 1, 0), 0)).toEqual(RED);
    expect(px(frame("Fest Gradient Flip", e, 1, 0.25), 0)).toEqual([128, 0, 128]);
  });

  it("Hue Drift turns red to green a third of the way round", () => {
    const e = fx({ ix: 0, c1: 0, c2: 0 });
    expect(px(frame("Fest Hue Drift", e, 0, 0), 0)).toEqual(RED);
    const turned = px(frame("Fest Hue Drift", fx({ ix: 0, c1: 255 * (1 / 3) * 1.05 }), 0, 0, 1), 0);
    expect(turned[1]).toBeGreaterThan(turned[0]);
  });
});

describe("shapes, washes and cuts", () => {
  const RED = [255, 0, 0];
  const BLUE = [0, 0, 255];
  const fx = (over: Partial<WledEffect> = {}): WledEffect => ({
    ...DEFAULT_WLED_EFFECT,
    col: [RED, [0, 0, 0], BLUE] as WledEffect["col"],
    ...over
  });
  const frame = (name: string, effect: WledEffect, cycle: number, frac: number, len = 20) =>
    renderFest({ name, effect, len, cycle, frac, palette: null, newCycle: false })!;
  const px = (rgb: Uint8Array, i: number) => Array.from(rgb.slice(i * 3, i * 3 + 3));

  it("Spotlight lights the middle and leaves the ends dark", () => {
    const out = frame("Fest Spotlight", fx({ ix: 64, c1: 0, c2: 128, c3: 0 }), 0, 0.5);
    expect(px(out, 10)).toEqual(RED);
    expect(px(out, 0)).toEqual([0, 0, 0]);
  });

  it("Ends lights both ends in their colors and leaves the middle dark", () => {
    const out = frame("Fest Ends", fx({ ix: 64, c1: 0, c3: 0 }), 0, 0.5);
    expect(px(out, 0)).toEqual(RED);
    expect(px(out, 19)).toEqual(BLUE);
    expect(px(out, 10)).toEqual([0, 0, 0]);
  });

  it("Stripes alternate lit and dark, the gaps in color B with Two colors", () => {
    const e = fx({ ix: 0, c1: 127, c2: 0, c3: 0 }); // 2 stripes of 10 px, the first 5 lit
    const out = frame("Fest Stripes", e, 0, 0.5);
    expect(px(out, 2)).toEqual(RED);
    expect(px(out, 7)).toEqual([0, 0, 0]);
    expect(px(out, 12)).toEqual(RED);
    expect(px(frame("Fest Stripes", { ...e, o2: true }, 0, 0.5), 7)).toEqual(BLUE);
  });

  it("White Hit is white on the beat and back to the color after", () => {
    const e = fx({ ix: 255, c1: 255, c2: 255 });
    expect(px(frame("Fest White Hit", e, 0, 0), 0)).toEqual([255, 255, 255]);
    expect(px(frame("Fest White Hit", e, 0, 0.9), 0)).toEqual(RED);
  });

  it("Negative shows the opposite color every other cycle", () => {
    const e = fx({ ix: 0 });
    expect(px(frame("Fest Negative", e, 0, 0.5), 0)).toEqual(RED);
    expect(px(frame("Fest Negative", e, 1, 0.5), 0)).toEqual([0, 255, 255]);
  });

  it("Blackout goes black for the dark part and comes back with a hit", () => {
    const e = fx({ ix: 64, c1: 160 }); // last quarter dark
    expect(px(frame("Fest Blackout", e, 0, 0.9), 0)).toEqual([0, 0, 0]);
    expect(px(frame("Fest Blackout", e, 1, 0), 0)).toEqual(RED);
    expect(frame("Fest Blackout", e, 0, 0.5)[0]).toBeLessThan(255);
  });

  it("Stutter chops faster toward the end of the cycle", () => {
    const e = fx({ ix: 255, c1: 32, c2: 127 });
    const chops = (from: number, to: number) => {
      let n = 0;
      let last = frame("Fest Stutter", e, 0, from)[0];
      for (let t = from; t < to; t += 0.001) {
        const v = frame("Fest Stutter", e, 0, t)[0];
        if (v !== last) n++;
        last = v;
      }
      return n;
    };
    expect(chops(0.8, 1)).toBeGreaterThan(chops(0, 0.2) * 4);
  });
});

describe("Fest Heartbeat", () => {
  it("lights the first frame of a beat fully, even after the short pulse", () => {
    const short = effect({ ix: 255, c1: 0 }); // pulse 5% of a cycle
    const late = { name: "Fest Heartbeat", effect: short, frac: 0.04 };
    expect(level(frame({ ...late, newCycle: false }))).toBeLessThan(20);
    expect(level(frame({ ...late, newCycle: true }))).toBe(255);
  });
});

describe("cycles below 0 (a clock running backwards)", () => {
  it("Gate keeps its pattern in order across cycle 0 with a step count that is no power of 2", () => {
    // 3 steps, only the first one on
    const e = effect({ ix: 255, c1: 1, c2: 0, c3: 3 });
    const on = [-3, -2, -1, 0, 1, 2].map(
      (cycle) => level(frame({ name: "Fest Gate", effect: e, cycle, frac: 0 })) > 0
    );
    expect(on).toEqual([true, false, false, true, false, false]);
  });
});
