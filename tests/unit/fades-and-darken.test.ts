import { fadeFactor, regionEffectAt } from "@backend/nest/features/led/automation";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import {
  layerBlendMode,
  MULTIPLY_BLEND_MODE,
  OVERLAY_BLEND_MODE
} from "@backend/nest/features/led/led.constants";
import type { WledEffect } from "@backend/nest/features/led/led.types";
import { encodeStatePacket } from "@backend/nest/features/led/wled.stream";
import { multiplyOver } from "@render/utils/stage-frames";
import { describe, expect, it } from "vitest";

const BEAT = 500;
const fx = (over: Partial<WledEffect> = {}): WledEffect => ({ ...DEFAULT_WLED_EFFECT, ...over });

describe("region fades", () => {
  it("ramps in over the fade-in beats and out over the fade-out beats", () => {
    const e = fx({ fadeIn: 2, fadeOut: 4 });
    expect(fadeFactor(e, 0, 8000, BEAT)).toBe(0);
    expect(fadeFactor(e, 500, 8000, BEAT)).toBe(0.5);
    expect(fadeFactor(e, 4000, 8000, BEAT)).toBe(1);
    expect(fadeFactor(e, 7000, 8000, BEAT)).toBe(0.5);
    expect(fadeFactor(e, 8000, 8000, BEAT)).toBe(0);
  });

  it("scales the region's brightness, curves included", () => {
    const region = { effect: fx({ bri: 200, fadeIn: 1 }), startMs: 1000, endMs: 5000 };
    expect(regionEffectAt(region, 250, BEAT).bri).toBe(100);
    expect(regionEffectAt(region, 2000, BEAT).bri).toBe(200);
  });

  it("leaves a region without fades as it is", () => {
    const region = { effect: fx({ bri: 200 }), startMs: 0, endMs: 1000 };
    expect(regionEffectAt(region, 0, BEAT)).toBe(region.effect);
  });
});

describe("darkening layers", () => {
  it("multiply only on upper layers set to darken", () => {
    expect(layerBlendMode({ layer: 1, effect: { blend: "darken" } })).toBe(MULTIPLY_BLEND_MODE);
    expect(layerBlendMode({ layer: 1, effect: {} })).toBe(OVERLAY_BLEND_MODE);
    expect(layerBlendMode({ layer: 0, effect: { blend: "darken" } })).toBeUndefined();
  });

  it("sets the multiply bit in the stream", () => {
    const opts = (multiply?: boolean) =>
      encodeStatePacket(1, false, [{ segId: 0, effect: fx(), multiply }])[10 + 8];
    expect(opts(true) & 0x20).toBe(0x20);
    expect(opts() & 0x20).toBe(0);
  });

  it("previews like the strip: white leaves, black cuts, brightness is the strength", () => {
    const rgb = Uint8Array.from([200, 100, 50, 200, 100, 50]);
    multiplyOver(rgb, Uint8Array.from([255, 255, 255, 0, 0, 0]), 0, 1);
    expect(Array.from(rgb)).toEqual([200, 100, 50, 0, 0, 0]);
    const half = Uint8Array.from([200, 100, 50]);
    multiplyOver(half, Uint8Array.from([0, 0, 0]), 0, 0.5);
    expect(Array.from(half)).toEqual([100, 50, 25]);
  });
});
