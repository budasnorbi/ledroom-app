import { afterEach, describe, expect, it } from "vitest";
import type { Region, WledCatalog } from "@backend/nest/features/led/led.types";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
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
  deviceId: "d",
  segId: 0,
  allStrips: false,
  allSegments: true,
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
  deviceId: "d",
  width: LEDS / 2,
  height: 1,
  rgb: new Uint8Array((LEDS / 2) * 3)
} as Frame;

afterEach(() => useWavesurferStore.setState({ livePreview: false, previewClock: null }));

describe("LocalFest on a downsampled live frame", () => {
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

describe("fullStrip", () => {
  it("stretches a downsampled frame to one pixel per LED", () => {
    const frame = { ...halfFrame, rgb: new Uint8Array([1, 1, 1, 2, 2, 2]) } as Frame;
    expect(Array.from(fullStrip(frame, 4))).toEqual([1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2]);
    expect(fullStrip(null, 2).length).toBe(6);
  });
});
