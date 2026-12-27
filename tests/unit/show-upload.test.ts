import { steadyTempo } from "@backend/nest/features/led/tempo";
import { SHOW_SAMPLE_MS, buildShow, showInputs } from "@backend/nest/features/led/show-upload";
import type { Region } from "@backend/nest/features/led/led.types";
import { SHOW_HEADER_BYTES, showFrameBytes } from "@backend/nest/features/led/wled.stream";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { describe, expect, it, vi } from "vitest";

const region = (
  id: string,
  startMs: number,
  endMs: number,
  fx: number,
  over: Partial<Region> = {}
) =>
  ({
    id,
    songId: "s",
    label: id,
    startMs,
    endMs,
    effect: { ...DEFAULT_WLED_EFFECT, fx },
    ...over
  }) as Region;

const target = {
  deck: 0,
  ownSegIds: [0],
  placeOf: () => ({ flip: false }),
  windows: false,
  tempo: steadyTempo(500),
  layerId: (segId: number, layer: number) => (layer ? 10 + segId : segId)
};

/** [ms, segment id, fx or "off"] per keyframe of an upload. */
const frames = (body: Buffer) =>
  Array.from({ length: body.readUInt32LE(12) }, (_, i) => {
    const o = SHOW_HEADER_BYTES + i * showFrameBytes(3);
    return [body.readFloatLE(o), body[o + 4], body[o + 5] ? body[o + 6] : "off"];
  });

describe("buildShow (uploaded DJ mode shows)", () => {
  it("has a keyframe per region start and one switching off at the end", () => {
    const show = buildShow([region("a", 0, 1000, 1), region("b", 1000, 2000, 2)], target)!;
    expect(frames(show.body)).toEqual([
      [0, 0, 1],
      [1000, 0, 2],
      [2000, 0, "off"]
    ]);
    expect(show.body.readUInt32LE(8)).toBe(show.hash);
    expect([...show.segIds]).toEqual([0]);
  });

  it("lets the region that started last win an overlap, and the other resume after it", () => {
    const show = buildShow([region("a", 0, 3000, 1), region("b", 1000, 2000, 2)], target)!;
    expect(frames(show.body).map(([ms, , fx]) => [ms, fx])).toEqual([
      [0, 1],
      [1000, 2],
      [2000, 1],
      [3000, "off"]
    ]);
  });

  it("plays region layers on their overlay segments, and only the base layer on deck 2", () => {
    const regions = [region("a", 0, 1000, 1), region("up", 0, 1000, 2, { layer: 1 })];
    expect([...buildShow(regions, target)!.segIds].sort()).toEqual([0, 10]);
    expect([...buildShow(regions, { ...target, deck: 1 })!.segIds]).toEqual([0]);
  });

  it("waits for overlay segments that aren't set up yet", () => {
    const regions = [region("up", 0, 1000, 2, { layer: 1 })];
    expect(buildShow(regions, { ...target, layerId: () => undefined })).toBeNull();
  });

  it("gives the same hash for the same show", () => {
    const regions = [region("a", 0, 1000, 1)];
    expect(buildShow(regions, target)!.hash).toBe(buildShow(regions, target)!.hash);
    expect(buildShow(regions, target)!.hash).not.toBe(
      buildShow([region("a", 0, 1000, 3)], target)!.hash
    );
  });

  it("stops building a show the device has no room for", () => {
    const fade = {
      bri: [
        { t: 0, v: 0, bend: 0 },
        { t: 60_000, v: 255, bend: 0 }
      ]
    };
    const regions = Array.from({ length: 50 }, (_, i) =>
      region(`r${i}`, i * 60_000, (i + 1) * 60_000, 1, { automation: fade })
    );
    const size = buildShow(regions.slice(0, 1), target)!.body.length;
    expect(buildShow(regions.slice(0, 1), { ...target, capacity: size })!.tooBig).toBeUndefined();
    expect(buildShow(regions.slice(0, 1), { ...target, capacity: size - 1 })!.tooBig).toBe(true);
    let placed = 0;
    const counting = { ...target, placeOf: () => (placed++, { flip: false }) };
    expect(buildShow(regions, { ...counting, capacity: 1000 })!.tooBig).toBe(true);
    expect(placed).toBeLessThan(2000); // one region's samples, not all fifty
  });

  it("samples a clock region's start with its cycle position 0 at the song's tempo", () => {
    const show = buildShow(
      [
        region("c", 500, 1500, 1, {
          effect: { ...DEFAULT_WLED_EFFECT, fx: 1, clock: true, period: 2 }
        })
      ],
      target
    )!;
    const o = SHOW_HEADER_BYTES + 4;
    expect(show.body.readInt32LE(o + 20)).toBe(1_000_000); // 2 beats at 120 BPM, in us
    expect(show.body.readInt32LE(o + 24)).toBe(0);
    expect(SHOW_SAMPLE_MS).toBeGreaterThan(0);
  });

  it("gives a spread region its window of the scene canvas, on a firmware that takes it", () => {
    const regions = [
      region("flow", 0, 1000, 1, {
        spread: "flow",
        effect: { ...DEFAULT_WLED_EFFECT, fx: 1, clock: true, period: 2 }
      })
    ];
    const show = buildShow(regions, {
      ...target,
      windows: true,
      placeOf: () => ({ flow: { from: 144, to: 288, total: 576 }, flip: false })
    })!;
    expect(show.body.toString("ascii", 0, 4)).toBe("LRS2");
    expect(show.body.length).toBe(SHOW_HEADER_BYTES + 2 * showFrameBytes(4));
    const block = SHOW_HEADER_BYTES + 4;
    expect([32, 34, 36].map((o) => show.body.readUInt16LE(block + o))).toEqual([144, 288, 576]);
  });

  it("leaves out the segments that are not in a region's strip group", () => {
    const regions = [
      region("all", 0, 1000, 1),
      region("wall", 1000, 2000, 2, { stripGroup: "g" }),
      region("up", 0, 1000, 3, { layer: 1, stripGroup: "g" })
    ];
    const show = buildShow(regions, {
      ...target,
      ownSegIds: [0, 1],
      placeOf: (segId: number, group?: string) => (group && segId === 0 ? null : { flip: false })
    })!;
    expect([...show.segIds].sort((a, b) => a - b)).toEqual([0, 1, 11]);
    const of = (id: number) => frames(show.body).filter(([, segId]) => segId === id);
    expect(of(0)).toEqual([
      [0, 0, 1],
      [1000, 0, "off"]
    ]);
    expect(of(1).map(([ms, , fx]) => [ms, fx])).toEqual([
      [0, 1],
      [1000, 2],
      [2000, "off"]
    ]);
  });
});

describe("showInputs (whether a show has to be built again)", () => {
  it("writes a long list of regions out once for all strips, and still tells the strips apart", () => {
    const toJSON = vi.fn(() => "regions");
    const regions = Object.assign([region("a", 0, 1000, 1)], { toJSON });
    const inputs = [0, 1, 0].map((segId) => showInputs(regions, { ...target, ownSegIds: [segId] }));
    expect(toJSON).toHaveBeenCalledTimes(1);
    expect(inputs[0]).not.toBe(inputs[1]);
    expect(inputs[0]).toBe(inputs[2]);
    expect(showInputs([region("b", 0, 1000, 1)], target)).not.toBe(inputs[0]);
  });
});
