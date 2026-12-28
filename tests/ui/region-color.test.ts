import type { Region, Rgb } from "@backend/nest/features/led/led.types";
import { describe, expect, it, vi } from "vitest";

vi.mock("@render/utils/trpc", () => ({ queryClient: {}, trpc: {}, trpcClient: {} }));

const { regionColor } = await import("@render/components/waveform/region-look");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");

const colorOf = (col: Rgb[], automation?: Region["automation"], selected = false) => {
  const region = { id: "r", effect: { fx: 1, col }, automation } as unknown as Region;
  useWavesurferStore.setState({ ledRegions: { r: region } });
  return regionColor("r", selected);
};
const BLACK: Rgb = [0, 0, 0];

describe("regionColor", () => {
  it("is the color of the region's lights: the brightest one, at full strength", () => {
    expect(colorOf([[255, 0, 80], BLACK, BLACK])).toMatch(/^rgba\(255, 0, 80, /);
    expect(colorOf([BLACK, [0, 0, 51], BLACK])).toMatch(/^rgba\(0, 0, 255, /);
  });

  it("follows a color curve, at its start", () => {
    const col0 = [{ t: 0, v: [0, 255, 0] as Rgb, bend: 0 }];
    expect(colorOf([[255, 0, 0], BLACK, BLACK], { col0 })).toMatch(/^rgba\(0, 255, 0, /);
  });

  it("is grey without any light, and stronger when selected", () => {
    expect(colorOf([BLACK, BLACK, BLACK])).toMatch(/^rgba\(140, 142, 148, /);
    const red: Rgb[] = [[255, 0, 0], BLACK, BLACK];
    expect(colorOf(red, undefined, true)).not.toBe(colorOf(red));
  });
});
