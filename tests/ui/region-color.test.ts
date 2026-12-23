import type { Region } from "@backend/nest/features/led/led.types";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@render/utils/trpc", () => ({ queryClient: {}, trpc: {}, trpcClient: {} }));

const { regionColor } = await import("@render/components/waveform/region-look");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");

const region = (id: string, fx: number, startMs: number, songId = "song") =>
  ({ id, songId, startMs, endMs: startMs + 1000, effect: { fx } }) as Region;
const show = (...regions: Region[]) =>
  useWavesurferStore.setState({ ledRegions: Object.fromEntries(regions.map((r) => [r.id, r])) });

describe("regionColor", () => {
  beforeEach(() => {
    show(region("other", 1, 0, "another song"));
    regionColor("other");
  });

  it("gives each effect its own color, the same one everywhere it plays", () => {
    show(...Array.from({ length: 12 }, (_, fx) => region(`r${fx}`, fx, fx * 1000)));
    expect(new Set(Array.from({ length: 12 }, (_, fx) => regionColor(`r${fx}`))).size).toBe(12);
    show(region("a", 5, 0), region("b", 9, 1000), region("c", 5, 2000));
    expect(regionColor("a")).toBe(regionColor("c"));
    expect(regionColor("a")).not.toBe(regionColor("b"));
  });

  it("keeps the colors when regions are reordered or added", () => {
    show(region("a", 5, 1000), region("b", 9, 2000));
    const [a, b] = [regionColor("a"), regionColor("b")];
    show(region("b", 9, 0), region("a", 5, 1000), region("c", 7, 500));
    expect([regionColor("a"), regionColor("b")]).toEqual([a, b]);
    expect([a, b]).not.toContain(regionColor("c"));
  });

  it("is stronger when selected", () => {
    show(region("a", 5, 0));
    expect(regionColor("a", true)).not.toBe(regionColor("a"));
  });
});
