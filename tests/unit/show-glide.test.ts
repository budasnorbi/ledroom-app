import { steadyTempo } from "@backend/nest/features/led/tempo";
import type { Region } from "@backend/nest/features/led/led.types";
import { buildShow, ShowTarget } from "@backend/nest/features/led/show-upload";
import { decodeGlideShow, glideBlock, holdBlock } from "@backend/nest/features/led/wled.stream";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { describe, expect, it } from "vitest";

const key = (t: number, v: unknown, bend = 0) => ({ t, v, bend });
const region = (startMs: number, endMs: number, over: Partial<Region> = {}) =>
  ({
    id: `r${startMs}`,
    songId: "s",
    label: "",
    startMs,
    endMs,
    effect: { ...DEFAULT_WLED_EFFECT, fx: 1 },
    ...over
  }) as Region;
const target = (over: Partial<ShowTarget> = {}): ShowTarget => ({
  deck: 0,
  ownSegIds: [0],
  placeOf: () => ({ flip: false }) as never,
  windows: true,
  tempo: steadyTempo(500),
  layerId: (segId, layer) => segId + layer * 4,
  ...over
});

/** What the strip shows at `ms`, worked out from the upload as festival_fx does. */
function shown(body: Buffer, ms: number, segId = 0): Buffer {
  const frames = decodeGlideShow(body).filter((f) => f.segments & (1 << segId));
  const i = frames.findLastIndex((f) => f.ms <= ms);
  const [a, b] = [frames[i], frames[i + 1]];
  return a.glides
    ? glideBlock(a.block, b.block, (ms - a.ms) / (b.ms - a.ms), ms - a.ms)
    : holdBlock(a.block, ms - a.ms);
}

/** Every 40 ms sample of the same show for firmware that doesn't glide. */
function samples(regions: Region[], over: Partial<ShowTarget> = {}) {
  const { body } = buildShow(regions, target(over))!;
  return Array.from({ length: body.readUInt32LE(12) }, (_, i) => {
    const o = 16 + i * 42;
    const block = Buffer.from(body.subarray(o + 4, o + 42));
    block[0] = 0;
    return { ms: body.readFloatLE(o), block };
  });
}

/** What differs visibly between two states: more than 2 steps of 255, or 1/100 of a cycle. */
function difference(a: Buffer, b: Buffer): string {
  const off: string[] = [];
  const opacity = (x: Buffer) => (x[10] << 8) | x[28];
  if (Math.abs(opacity(a) - opacity(b)) > Math.max(32, opacity(b) * 0.03)) off.push("opacity");
  for (const i of [3, 4, 5, 6, 7, 11, 12, 13, 14, 15, 16, 17, 18, 19])
    if (Math.abs(a[i] - b[i]) > 2) off.push(`byte ${i}`);
  for (const i of [1, 2, 8, 9]) if (a[i] !== b[i]) off.push(`byte ${i}`);
  if (Math.abs(a.readInt32LE(24) - b.readInt32LE(24)) > 655) off.push("position");
  return off.join();
}

const curves: Record<string, Region["automation"]> = {
  "a bent fade": { bri: [key(0, 0, 0.8), key(3000, 255, -0.6), key(8000, 20)] },
  "a hard step": { bri: [key(0, 10), key(4000, 200), key(4000, 30), key(8000, 255)] },
  "steps right after each other": {
    bri: Array.from({ length: 40 }, (_, i) => key(i * 200, i % 2 ? 255 : 0, 0.5))
  },
  "colors, size and period": {
    col0: [key(0, [255, 0, 0]), key(8000, [0, 80, 255])],
    ix: [key(0, 0, -0.9), key(8000, 255)],
    period: [key(0, 1), key(4000, 0)]
  },
  "a direction that turns": { dir: [key(0, 1), key(4000, -1), key(8000, 1)] }
} as never;

describe("gliding shows (LRS3)", () => {
  it.each(Object.keys(curves))("follow %s at every moment", (name) => {
    const effect = { ...DEFAULT_WLED_EFFECT, fx: 1, clock: true, period: 2 };
    const regions = [region(0, 8000, { effect, automation: curves[name] }), region(8000, 9000)];
    const { body } = buildShow(regions, target({ glides: true }))!;
    const live = samples(regions);
    expect(live.length).toBeGreaterThan(20);
    for (const { ms, block } of live) {
      const strip = shown(body, ms);
      // a strip that turns around does so within one 40 ms piece
      const turned = (t: number) => t >= 0 && (shown(body, t)[8] & 8) === (block[8] & 8);
      if (turned(ms - 40) || turned(ms + 40)) strip[8] = (strip[8] & ~8) | (block[8] & 8);
      expect(difference(strip, block), `${ms} ms`).toBe("");
    }
    expect(shown(body, 9500)[1]).toBe(0); // off after the last region
  });

  it("take a small part of the room the samples took", () => {
    const regions = [region(0, 60_000, { automation: curves["a bent fade"] })];
    const glides = buildShow(regions, target({ glides: true }))!.body.length;
    expect(glides).toBeLessThan(buildShow(regions, target())!.body.length / 5);
  });

  it("send what several segments share once", () => {
    const regions = [region(0, 8000, { automation: curves["a bent fade"] })];
    const one = buildShow(regions, target({ glides: true }))!;
    const four = buildShow(regions, target({ glides: true, ownSegIds: [0, 1, 2, 3] }))!;
    expect(four.body.length).toBe(one.body.length);
    expect([...four.segIds]).toEqual([0, 1, 2, 3]);
    expect(shown(four.body, 4000, 3)).toEqual(shown(one.body, 4000));
  });

  it("say so when they don't fit, or a segment number doesn't", () => {
    const regions = [region(0, 8000, { automation: curves["a bent fade"] })];
    const { length } = buildShow(regions, target({ glides: true }))!.body;
    const fits = (over: Partial<ShowTarget>) =>
      !buildShow(regions, target({ glides: true, ...over }))!.tooBig;
    expect(fits({ capacity: length })).toBe(true);
    expect(fits({ capacity: length - 1 })).toBe(false);
    expect(fits({ ownSegIds: [40] })).toBe(false);
  });
});
