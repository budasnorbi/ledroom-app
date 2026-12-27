import { afterEach, describe, expect, it, vi } from "vitest";
import type { Region, WledCatalog } from "@backend/nest/features/led/led.types";
import type { StripPlace } from "@backend/nest/features/led/canvas";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import * as fest from "@render/utils/fest-render";
import { fullStrip, LocalFest, type Frame } from "@render/utils/stage-frames";

const LEDS = 40;
const ODD_EVEN = 1;

const catalog: WledCatalog = {
  name: "strip",
  ver: "0.15",
  ledCount: LEDS,
  frameTimeMs: 25,
  is2D: false,
  effects: ["Solid", "Fest Odd Even"],
  fxdata: [
    "",
    "Rate (no clock),Group size,Decay,,,Palette,Two colors;A,Bg,B;!;1;sx=200,ix=16,c1=0"
  ],
  palettes: ["Default"],
  segments: [
    { id: 0, start: 0, stop: 20 },
    { id: 1, start: 20, stop: LEDS }
  ],
  maxSegments: 32,
  paletteDefs: {}
};

const region = {
  id: "r",
  songId: "s",
  label: "R",
  startMs: 0,
  endMs: 10_000,
  effect: {
    fx: ODD_EVEN,
    sx: 200,
    ix: 16, // groups of 2 LEDs
    c1: 0,
    c2: 0,
    c3: 0,
    o1: false,
    o2: false,
    o3: false,
    pal: 0,
    period: 1,
    clock: true,
    col: [
      [255, 0, 0],
      [0, 0, 0],
      [0, 0, 0]
    ]
  }
} as unknown as Region;

/** The device's live view of a long strip: every 2nd LED. */
const halfFrame: Frame = {
  width: LEDS / 2,
  height: 1,
  rgb: new Uint8Array((LEDS / 2) * 3)
} as Frame;

afterEach(() => useWavesurferStore.setState({ livePreview: false, previewClock: null }));

describe("LocalFest on a downsampled live frame", () => {
  it("leaves the segments outside the region's strip group dark", () => {
    useWavesurferStore.setState({
      bpm: 120,
      livePreview: true,
      previewClock: { regionId: "r", atMs: 100 },
      ledRegions: { r: { ...region, stripGroup: "g" } }
    });
    const out = new LocalFest().compose("d", catalog, halfFrame, undefined, (segment, group) =>
      group === "g" && segment.start === 0 ? null : { flip: false }
    )!;
    const lit = (from: number) => out.rgb.slice(from * 3, (from + 20) * 3).some((v) => v > 0);
    expect([lit(0), lit(20)]).toEqual([false, true]);
  });

  it("draws a layer once: not over the live frame that has it already", () => {
    const layer = { ...region, id: "l", layer: 1 };
    const compose = (rgb: number, others: Record<string, Region>) => {
      useWavesurferStore.setState({
        bpm: 120,
        livePreview: true,
        previewClock: { regionId: "l", atMs: 100 },
        ledRegions: { ...others, l: layer }
      });
      const live = { width: LEDS, height: 1, rgb: new Uint8Array(LEDS * 3).fill(rgb) } as Frame;
      return new LocalFest().compose("d", catalog, live)!.rgb;
    };
    // nothing under it: the layer as it is, whatever the frame shows
    expect(compose(90, {})).toEqual(compose(0, {}));
    // over an effect that runs on the device: the frame has both
    const device = { ...region, id: "b", effect: { ...region.effect, fx: 5, clock: undefined } };
    expect([...new Set(compose(90, { b: device as Region }))]).toEqual([90]);
    // the same with that effect on a layer in between
    const between = { ...device, layer: 1 } as Region;
    layer.layer = 2;
    expect([...new Set(compose(90, { b: between }))]).toEqual([90]);
  });

  it("draws the effect LED by LED over the whole strip", () => {
    useWavesurferStore.setState({
      bpm: 120,
      livePreview: true,
      previewClock: { regionId: "r", atMs: 100 },
      ledRegions: { r: region }
    });
    const out = new LocalFest().compose("d", catalog, halfFrame)!;
    expect(out.rgb.length).toBe(LEDS * 3);
    const lit = Array.from({ length: LEDS }, (_, i) => (out.rgb[i * 3] > 0 ? 1 : 0));
    // groups of 2 LEDs taking turns in each segment, the second segment (past the frame's length) too
    expect(lit.join("")).toBe("1100".repeat(LEDS / 4));
  });
});

describe("LocalFest on strips that vary the show", () => {
  it("keeps a hit on the beat, as the strips do (cycleOffset)", () => {
    const draw = (period: number, offset: number) => {
      useWavesurferStore.setState({
        bpm: 120,
        livePreview: true,
        previewClock: { regionId: "r", atMs: 450 * period },
        ledRegions: { r: { ...region, effect: { ...region.effect, period } } }
      });
      const varied = { mirror: false, offset, swapColors: false };
      return new LocalFest().compose("d", catalog, halfFrame, varied)!.rgb;
    };
    expect(draw(1, 0.25)).toEqual(draw(1, 0));
    expect(draw(2, 0.25)).toEqual(draw(2, 0.5));
    expect(draw(2, 0.25)).not.toEqual(draw(2, 0));
  });
});

describe("LocalFest over the scene canvas", () => {
  /** What strips of 40 LEDs show of the region, one after the other, given their places. */
  const draw = (leds: number, places: (StripPlace | undefined)[], spread?: Region["spread"]) => {
    const one: WledCatalog = {
      ...catalog,
      ledCount: leds,
      effects: ["Solid", "Fest Comet"],
      fxdata: ["", "Fest Comet@Rate (no clock),Tail,,,,Palette;A,Bg,B;!;1;sx=200,ix=80"],
      segments: [{ id: 0, start: 0, stop: leds }] as WledCatalog["segments"]
    };
    useWavesurferStore.setState({
      bpm: 120,
      livePreview: true,
      previewClock: { regionId: "r", atMs: 270 },
      ledRegions: { r: { ...region, spread, effect: { ...region.effect, ix: 80 } } }
    });
    const frame = { width: leds, height: 1, rgb: new Uint8Array(leds * 3) } as Frame;
    return places.flatMap((place, i) => [
      ...new LocalFest().compose(`d${i}`, one, frame, undefined, place && (() => place))!.rgb
    ]);
  };
  const place = (from: number, to: number, total: number): StripPlace => ({
    flow: { from, to, total },
    flip: to < from
  });

  it("two strips flowing show the picture of one strip twice as long", () => {
    const whole = draw(80, [undefined]);
    expect(whole.some((v) => v > 0)).toBe(true);
    expect(draw(40, [place(0, 40, 80), place(40, 80, 80)], "flow")).toEqual(whole);
    // the second strip wired backwards: the same picture from its other end
    const flipped = draw(40, [place(0, 40, 80), place(80, 40, 80)], "flow");
    const pixels = (rgb: number[]) =>
      Array.from({ length: rgb.length / 3 }, (_, i) => rgb.slice(i * 3, i * 3 + 3).join());
    expect(pixels(flipped).slice(40).reverse()).toEqual(pixels(whole).slice(40));
  });

  it("stepping, a strip is one pixel: all its LEDs alike", () => {
    const rgb = draw(40, [{ step: { from: 0, to: 1, total: 4 }, flip: false }], "step");
    expect(
      new Set(Array.from({ length: 40 }, (_, i) => rgb.slice(i * 3, i * 3 + 3).join())).size
    ).toBe(1);
  });
});

describe("fullStrip", () => {
  it("stretches a downsampled frame to one pixel per LED", () => {
    const frame = { ...halfFrame, rgb: new Uint8Array([1, 1, 1, 2, 2, 2]) } as Frame;
    expect(Array.from(fullStrip(frame, 4))).toEqual([1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2]);
    expect(fullStrip(null, 2).length).toBe(6);
  });
});

describe("a stock WLED effect on an upper layer", () => {
  afterEach(() => useWavesurferStore.setState({ ledRegions: {}, livePreview: true }));

  it("shows from the live frame, which has it over the base", () => {
    const stock = {
      ...region,
      id: "top",
      layer: 1,
      effect: { ...region.effect, fx: 2, clock: false }
    };
    useWavesurferStore.setState({
      bpm: 120,
      livePreview: true,
      ledRegions: { r: region, top: stock as Region },
      previewClock: { regionId: "r", atMs: 100 } as never
    });
    const frame: Frame = {
      ...halfFrame,
      width: LEDS,
      rgb: new Uint8Array(LEDS * 3).fill(77)
    };
    const both = {
      ...catalog,
      effects: [...catalog.effects, "Android"],
      fxdata: [...catalog.fxdata, ""]
    };
    const out = new LocalFest().compose("d", both, frame);
    expect([...(out ?? frame).rgb].every((v) => v === 77)).toBe(true);
  });
});

describe("LocalFest on two strips with a custom palette each", () => {
  it("draws each strip in its own palette, though both number it alike", () => {
    const plain = (rgb: number[]) => ({ ...catalog, paletteDefs: { "255": [[0, ...rgb]] } });
    useWavesurferStore.setState({
      bpm: 120,
      livePreview: true,
      ledRegions: { r: { ...region, effect: { ...region.effect, pal: 255, o1: true } } },
      previewClock: { regionId: "r", atMs: 0 }
    });
    const local = new LocalFest();
    const first = (id: string, rgb: number[]) => [
      ...local.compose(id, plain(rgb), null)!.rgb.subarray(0, 3)
    ];
    expect(first("room", [0, 255, 0])).toEqual([0, 255, 0]);
    expect(first("desk", [0, 0, 255])).toEqual([0, 0, 255]);
  });
});

describe("LocalFest with an effect spread over the scene", () => {
  it("draws the canvas once a frame, not once for every segment of every strip", () => {
    const drawn = vi.spyOn(fest, "renderFest");
    const spread: Region = { ...region, spread: "flow" };
    const show = (atMs: number) =>
      useWavesurferStore.setState({
        bpm: 120,
        livePreview: true,
        previewClock: { regionId: "r", atMs },
        ledRegions: { r: spread }
      });
    const local = new LocalFest();
    /** The stage's ten strips, each with palettes of its own as read from it. */
    const stage = () =>
      Array.from({ length: 10 }, (_, n) => {
        const place = ({ start, stop }: { start: number; stop: number }) => ({
          flip: false,
          flow: { from: n * LEDS + start, to: n * LEDS + stop, total: 10 * LEDS }
        });
        return [...local.compose(`d${n}`, structuredClone(catalog), null, undefined, place)!.rgb];
      }).flat();

    show(100);
    const first = stage();
    expect(drawn).toHaveBeenCalledTimes(1);
    expect(first).toEqual([...(drawn.mock.results[0].value as Uint8Array)]);
    show(600); // the next group of LEDs
    expect(stage()).not.toEqual(first);
    expect(drawn).toHaveBeenCalledTimes(2);
  });
});
