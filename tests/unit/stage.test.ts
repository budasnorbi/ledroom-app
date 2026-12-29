import { describe, expect, it } from "vitest";
import {
  aroundStage,
  GRID_SIZE,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  nextStripY,
  placeDevices,
  stripLedCount,
  stripsBounds,
  objectLines,
  chainLines,
  segmentLines,
  ledPositions,
  ledPositions3D,
  mixInTube,
  tubeRuns,
  clampToPlan,
  turned
} from "@renderer/utils/stage";

const device = (id: string, x: number | null, y: number | null) =>
  ({ id, name: id, host: id, x, y, rotation: 0 }) as never;

describe("clampToPlan", () => {
  it("keeps a strip on the plan however it is turned, and centers one that is too long", () => {
    const across = clampToPlan({ rotation: 0, length: 584 }, 0, 0);
    expect(across.x).toBeCloseTo(292);
    const upright = clampToPlan({ rotation: 90, length: 584 }, 0, 0);
    expect(upright.x).toBeLessThan(20);
    expect(upright.y).toBeCloseTo(292);
    expect(clampToPlan({ rotation: 0, length: 3600 }, 1800, 100).x).toBe(WORLD_WIDTH / 2);
  });
});

describe("turned", () => {
  it("moves a strip turned upright at the plan's edge back onto the plan", () => {
    const strip = { id: "a", x: 1200, y: 100, rotation: 0 };
    const upright = turned(strip, 90, { length: 800 });
    expect(upright).toMatchObject({ id: "a", x: 1200, rotation: 90 });
    expect(upright.y).toBeCloseTo(400);
    expect(turned({ ...strip, y: 600 }, 90, { length: 800 }).y).toBe(600); // fits where it is
  });
});

describe("stripLedCount", () => {
  it("defaults to 60 until the catalog is known", () => {
    expect(stripLedCount(undefined)).toBe(60);
    expect(stripLedCount({ ledCount: 144 } as never)).toBe(144);
  });
});

describe("nextStripY", () => {
  it("starts a quarter down the stage and steps by the gap", () => {
    expect(nextStripY(0)).toBe(WORLD_HEIGHT / 4);
    expect(nextStripY(300)).toBe(360);
  });

  it("snaps to the grid", () => {
    expect(nextStripY(305)).toBe(360);
    expect(nextStripY(311)).toBe(380);
  });
});

describe("placeDevices", () => {
  it("keeps placed devices and stacks unplaced ones below", () => {
    const out = placeDevices([device("a", 100, 200), device("b", null, null)]);
    expect(out[0]).toMatchObject({ id: "a", x: 100, y: 200 });
    expect(out[1]).toMatchObject({ id: "b", x: WORLD_WIDTH / 2, y: 260 });
  });

  it("stacks several unplaced devices without overlapping", () => {
    const out = placeDevices([
      device("a", null, null),
      device("b", null, null),
      device("c", null, null)
    ]);
    const ys = out.map((d) => d.y);
    expect(new Set(ys).size).toBe(3);
  });

  it("stays on the grid", () => {
    const out = placeDevices([device("a", null, null)]);
    expect(out[0].y % GRID_SIZE).toBe(0);
  });
});

describe("stripsBounds", () => {
  it("is null for no strips", () => {
    expect(stripsBounds([])).toBeNull();
  });

  it("covers an unrotated strip", () => {
    const b = stripsBounds([{ x: 100, y: 50, rotation: 0, length: 200 }])!;
    expect(b).toEqual({ minX: 0, minY: 43, maxX: 200, maxY: 57 });
  });

  it("covers a rotated strip", () => {
    const b = stripsBounds([{ x: 0, y: 0, rotation: 90, length: 200 }])!;
    expect(Math.round(b.minY)).toBe(-100);
    expect(Math.round(b.maxY)).toBe(100);
    expect(Math.round(b.minX)).toBe(-7);
    expect(Math.round(b.maxX)).toBe(7);
  });
});

describe("stage objects", () => {
  it("makes a line per own WLED segment, in LED order, with uncovered LEDs as lines too", () => {
    const seg = (id: number, start: number, stop: number, name?: string) => ({
      id,
      start,
      stop,
      name
    });
    expect(
      segmentLines("room", [
        seg(1, 91, 279),
        seg(0, 0, 91),
        seg(4, 0, 499, "LEDroom layer 2"),
        seg(2, 279, 380),
        seg(3, 400, 499)
      ])
    ).toEqual([
      { deviceId: "room", start: 0, count: 91, turn: 0 },
      { deviceId: "room", start: 91, count: 188, turn: 90 },
      { deviceId: "room", start: 279, count: 101, turn: 90 },
      { deviceId: "room", start: 380, count: 20, turn: 0 },
      { deviceId: "room", start: 400, count: 99, turn: 90 }
    ]);
  });

  it("chains each strip's lines from its first line's start, skipping gaps", () => {
    const line = (deviceId: string, start: number, count: number) => ({
      deviceId,
      start,
      count,
      turn: 90
    });
    expect(
      chainLines([
        line("room", 10, 91),
        line("", 0, 40),
        line("room", 0, 188),
        line("desk", 5, 30),
        line("room", 999, 101)
      ]).map((l) => l.start)
    ).toEqual([10, 0, 101, 5, 289]);
  });

  it("joins the lines end to start, turning clockwise, centered on the shape", () => {
    const shape = objectLines(
      [150, 300, 150, 300].map((count, i) => ({
        deviceId: "room",
        start: 0,
        count,
        turn: i ? 90 : 0
      }))
    );
    expect(shape.width).toBe(600);
    expect(shape.height).toBe(1200);
    expect(shape.lines.map(({ x, y, ux, uy }) => [x, y, ux, uy])).toEqual([
      [-300, -600, 4, 0],
      [300, -600, 0, 4],
      [300, 600, -4, 0],
      [-300, 600, 0, -4]
    ]);
  });

  it("bounds an object by its size plus the line thickness", () => {
    const b = stripsBounds([{ x: 0, y: 0, rotation: 0, length: 600, height: 1200 }])!;
    expect(b).toEqual({ minX: -307, minY: -607, maxX: 307, maxY: 607 });
  });
});

describe("aroundStage", () => {
  it("goes by where the LEDs are, not by a strip's own hidden place", () => {
    // a square room as one object, its strips stacked elsewhere on the plan
    const ids = ["right", "top", "left", "bottom"];
    const strips = ids.map((id, i) => ({ id, x: 500, y: 40 * i, rotation: 0, ledCount: 100 }));
    const line = (deviceId: string, turn: number) => ({ deviceId, start: 0, count: 100, turn });
    const lines = [line("top", 0), line("right", 90), line("bottom", 90), line("left", 90)];
    const around = aroundStage(strips, [{ x: 0, y: 0, rotation: 0, lines }]);
    const from = around.indexOf("top");
    const order = [0, 1, 2, 3].map((i) => around[(from + i) % 4]);
    expect(order).toEqual(["top", "right", "bottom", "left"]);
  });

  it.each([0, 90, 180, 270])(
    "goes along a row or a column of strips turned %i degrees",
    (rotation) => {
      // saved in no particular order; adding up the LEDs' places leaves tiny differences between them
      const at = [3, 0, 5, 1, 4, 2, 6].map((i) => ({ id: `${i}`, at: 340 + i * 140 }));
      const of = { rotation, ledCount: 144 };
      const row = aroundStage(
        at.map((s) => ({ id: s.id, x: s.at, y: 500, ...of })),
        []
      );
      const column = aroundStage(
        at.map((s) => ({ id: s.id, x: 1210, y: s.at, ...of })),
        []
      );
      expect([row.join(""), column.join("")]).toEqual(["0123456", "0123456"]);
    }
  );
});

describe("ledPositions3D", () => {
  const strip = { id: "a", x: 100, y: 50, ledCount: 2 };
  const places = (strips: Parameters<typeof ledPositions3D>[0], objects = [] as never[]) =>
    ledPositions3D(strips, objects).map((l) => [l.x, l.y, l.height].map(Math.round));

  it("stands a strip that is upright on the plan on its lower end, the plan's top is its top", () => {
    expect(places([{ ...strip, rotation: 90 }])).toEqual([
      [100, 50, 6],
      [100, 50, 2]
    ]);
    expect(places([{ ...strip, rotation: -90 }])[0]).toEqual([100, 50, 2]);
  });

  it("leaves lying and slanted strips and built objects on the floor", () => {
    for (const rotation of [0, 180, 45]) {
      expect(places([{ ...strip, rotation }]).map((p) => p[2])).toEqual([0, 0]);
    }
    const line = { deviceId: "a", start: 0, count: 2, turn: 0 };
    const object = { x: 0, y: 0, rotation: 90, lines: [line] } as never;
    expect(places([{ ...strip, rotation: 90 }], [object]).map((p) => p[2])).toEqual([0, 0]);
  });
});

describe("the light in a tube", () => {
  const mix = (light: number[], runs: number[]) => {
    const out = new Float32Array(light.length);
    mixInTube(new Float32Array(light), runs, out);
    return [...out];
  };

  it("spreads one LED's light evenly over its neighbours, and leaves an even color as it is", () => {
    const one = Array.from({ length: 21 * 3 }, (_, i) => (i === 30 ? 1 : 0));
    const red = mix(one, Array(21).fill(0)).filter((_, i) => i % 3 === 0);
    expect(red[10]).toBeLessThan(0.3);
    expect(red[9]).toBeCloseTo(red[11]);
    expect(red[9]).toBeGreaterThan(red[10] * 0.7);
    expect(red[8]).toBeLessThan(red[9]);
    for (const v of mix(Array(30).fill(0.5), Array(10).fill(0))) expect(v).toBeCloseTo(0.5);
  });

  it("does not mix across a gap or into another strip", () => {
    const at = (deviceId: string, x: number) => ({ deviceId, led: 0, x, y: 0, height: 0 });
    const runs = tubeRuns([at("a", 0), at("a", 4), at("a", 40), at("b", 44)]);
    expect(runs).toEqual([0, 0, 1, 2]);
    expect(mix([0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0], runs)).toEqual([
      0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0
    ]);
  });
});

describe("ledPositions", () => {
  it("lays a strip's LEDs along it, centered and rotated", () => {
    const leds = ledPositions([{ id: "a", x: 100, y: 50, rotation: 90, ledCount: 2 }], []);
    expect(leds.map((l) => [l.led, Math.round(l.x), Math.round(l.y)])).toEqual([
      [0, 100, 48],
      [1, 100, 52]
    ]);
  });

  it("puts a strip in an object along the object's lines, not on its own", () => {
    const leds = ledPositions(
      [{ id: "a", x: 0, y: 0, rotation: 0, ledCount: 10 }],
      [{ x: 0, y: 0, rotation: 0, lines: [{ deviceId: "a", start: 3, count: 2, turn: 0 }] }]
    );
    expect(leds.map((l) => [l.led, l.x, l.y])).toEqual([
      [3, -2, 0],
      [4, 2, 0]
    ]);
  });
});
