import type { WledEffect } from "@backend/nest/features/led/led.types";
import { encodeStatePacket } from "@backend/nest/features/led/wled.stream";
import { describe, expect, it } from "vitest";

const HEADER = 10;
const SEGMENT = 29;

const effect: WledEffect = {
  fx: 42,
  sx: 300, // clamped to 255
  ix: 12.6, // rounded
  c1: 1,
  c2: 2,
  c3: 3,
  o1: true,
  o2: false,
  o3: true,
  pal: 7,
  bri: 200,
  col: [
    [255, 0, 10],
    [1, 2, 3],
    [-5, 999, 4]
  ]
};

describe("encodeStatePacket (festival_fx UDP state stream)", () => {
  const buf = encodeStatePacket(7, true, [
    { segId: 3, effect, clock: { periodMs: 500, position: 2.5 }, hold: true },
    { segId: 4 }
  ]);

  it("writes the header", () => {
    expect(buf.length).toBe(HEADER + 2 * SEGMENT);
    expect(buf.toString("ascii", 0, 4)).toBe("LRF2");
    expect(buf.readUInt32LE(4)).toBe(7);
    expect(buf[8]).toBe(1); // muted
    expect(buf[9]).toBe(2); // segments
  });

  it("writes a lit segment with clamped bytes", () => {
    const o = HEADER;
    expect([buf[o], buf[o + 1], buf[o + 2]]).toEqual([3, 1, 42]);
    expect([buf[o + 3], buf[o + 4], buf[o + 5], buf[o + 6], buf[o + 7]]).toEqual([
      255, 13, 1, 2, 3
    ]);
    expect(buf[o + 8]).toBe(0b1_0101); // o1 + o3 + hold
    expect(buf[o + 9]).toBe(7);
    expect(buf[o + 10] * 256 + buf[o + 28]).toBe(200 * 257); // 16 bit opacity
    expect([...buf.subarray(o + 11, o + 20)]).toEqual([255, 0, 10, 1, 2, 3, 0, 255, 4]);
    expect(buf.readUInt32LE(o + 20)).toBe(500_000); // µs
    expect(buf.readInt32LE(o + 24)).toBe(2.5 * 65536); // Q16.16 cycles
  });

  it("writes an off segment as id + zeros", () => {
    const o = HEADER + SEGMENT;
    expect(buf[o]).toBe(4);
    expect([...buf.subarray(o + 1, o + SEGMENT)].every((b) => b === 0)).toBe(true);
  });

  it("defaults the opacity to full and leaves the clock empty without one", () => {
    const b = encodeStatePacket(1, false, [{ segId: 0, effect: { ...effect, bri: undefined } }]);
    expect(b[8]).toBe(0);
    expect([b[HEADER + 10], b[HEADER + 28]]).toEqual([255, 255]);
    expect(b.readUInt32LE(HEADER + 20)).toBe(0);
  });

  it("keeps the fraction of a curved brightness", () => {
    const b = encodeStatePacket(1, false, [{ segId: 0, effect: { ...effect, bri: 0.5 } }]);
    expect(b[HEADER + 10] * 256 + b[HEADER + 28]).toBe(129); // 0.5 * 257, rounded
  });

  it("writes a backwards clock as a negative cycle length", () => {
    const b = encodeStatePacket(1, false, [
      { segId: 0, effect, clock: { periodMs: -250, position: 1 } }
    ]);
    expect(b.readInt32LE(HEADER + 20)).toBe(-250_000);
  });

  it("wraps the sequence number into 32 bits", () => {
    expect(encodeStatePacket(2 ** 32 + 5, false, []).readUInt32LE(4)).toBe(5);
  });

  it("writes the window of the scene canvas, the whole segment without one", () => {
    const b = encodeStatePacket(
      1,
      false,
      [
        { segId: 0, effect, window: { from: 288, to: 144, total: 576 } },
        { segId: 1, effect }
      ],
      4
    );
    expect(b.toString("ascii", 0, 4)).toBe("LRF4");
    expect(b.length).toBe(HEADER + 2 * 38 + 3); // and an empty audio block
    const window = (at: number) => [32, 34, 36].map((o) => b.readUInt16LE(at + o));
    expect(window(HEADER)).toEqual([288, 144, 576]);
    expect(window(HEADER + 38)).toEqual([0, 0, 0]);
  });
});
