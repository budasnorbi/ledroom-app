import {
  canvasPixel,
  mirrorWindow,
  type SceneLayout,
  stripPlace
} from "@backend/nest/features/led/canvas";
import { describe, expect, it } from "vitest";

const line = (deviceId: string, start: number, count: number, flip?: boolean) => ({
  deviceId,
  start,
  count,
  turn: 0,
  flip
});
const object = (...lines: ReturnType<typeof line>[]) => ({ lines });
const whole = (stop: number) => ({ start: 0, stop });

describe("stripPlace", () => {
  it("lays a controller's four walls end to end", () => {
    const scene: SceneLayout = {
      objects: [
        object(
          line("room", 0, 91),
          line("room", 91, 188),
          line("room", 279, 101),
          line("room", 380, 119)
        )
      ],
      strips: [{ id: "room", ledCount: 499 }]
    };
    expect(stripPlace(scene, "room", { start: 91, stop: 279 })).toEqual({
      flow: { from: 91, to: 279, total: 499 },
      step: { from: 1, to: 2, total: 4 },
      flip: false
    });
  });

  it("a segment over several lines steps through all of them", () => {
    const scene: SceneLayout = {
      objects: [object(line("room", 0, 50), line("room", 50, 50), line("desk", 0, 50))],
      strips: []
    };
    expect(stripPlace(scene, "room", whole(100))!.step).toEqual({ from: 0, to: 2, total: 3 });
  });

  it("counts gaps when flowing, skips them when stepping, and turns a flipped line", () => {
    const scene: SceneLayout = {
      objects: [object(line("a", 0, 60), line("", 0, 30), line("b", 0, 60, true))],
      strips: []
    };
    expect(stripPlace(scene, "b", whole(60))).toEqual({
      flow: { from: 150, to: 90, total: 150 },
      step: { from: 1, to: 2, total: 2 },
      flip: true
    });
  });

  it("a strip partly in an object keeps the size of the picture on the LEDs in it", () => {
    const scene: SceneLayout = {
      objects: [object(line("a", 0, 100), line("b", 20, 60))],
      strips: []
    };
    const shown = (id: string, leds: number, from: number, count: number) => {
      const { flow } = stripPlace(scene, id, whole(leds))!;
      return Array.from({ length: count }, (_, i) => canvasPixel(flow!, leds, from + i));
    };
    // LEDs 100-143 of `a` are in no line, nor are 0-19 and 80-143 of `b`
    expect(shown("a", 144, 0, 100)).toEqual(Array.from({ length: 100 }, (_, i) => i));
    expect(shown("b", 144, 20, 60)).toEqual(Array.from({ length: 60 }, (_, i) => 100 + i));
    // lines in another order than the strip's LEDs: the rest of the strip counts from its end
    const mixed = [line("c", 50, 10), line("c", 0, 50), line("c", 60, 10)];
    expect(stripPlace({ objects: [object(...mixed)], strips: [] }, "c", whole(144))?.flow).toEqual({
      from: 0,
      to: 144,
      total: 70
    });
    // the window goes past the canvas: mirrored it still fits the wire (unsigned)
    expect(mirrorWindow(stripPlace(scene, "b", whole(144))!.flow!).to).toBe(0);
  });

  it("gives every object a canvas of its own, and the loose strips one in stage order", () => {
    const scene: SceneLayout = {
      objects: [object(line("desk", 0, 40))],
      strips: [
        { id: "x", ledCount: 60 },
        { id: "desk", ledCount: 40 },
        { id: "y", ledCount: 50 }
      ]
    };
    // alone on its canvas: nothing to step to
    expect(stripPlace(scene, "desk", whole(40))).toEqual({
      flow: { from: 0, to: 40, total: 40 },
      step: undefined,
      flip: false
    });
    expect(stripPlace(scene, "y", whole(50))!.flow).toEqual({ from: 60, to: 110, total: 110 });
    expect(stripPlace(scene, "unknown", whole(50))).toEqual({ flip: false });
  });
});

describe("stripPlace in a strip group", () => {
  const inGroup = (l: ReturnType<typeof line>) => ({ ...l, groups: ["g"] });
  const scene: SceneLayout = {
    objects: [
      object(
        inGroup(line("a", 0, 60)),
        line("", 0, 10),
        inGroup(line("b", 0, 60)),
        line("", 0, 30),
        line("c", 0, 60)
      )
    ],
    strips: [{ id: "desk", ledCount: 40, groups: ["g"] }]
  };

  it("is one canvas of the group's strips and the gaps between them", () => {
    expect(stripPlace(scene, "b", whole(60), "g")).toEqual({
      flow: { from: 70, to: 130, total: 170 },
      step: { from: 1, to: 2, total: 3 },
      flip: false
    });
    expect(stripPlace(scene, "desk", whole(40), "g")!.flow).toEqual({
      from: 130,
      to: 170,
      total: 170
    });
    expect(stripPlace(scene, "c", whole(60), "g")).toBeNull();
  });

  it("counts as none when no strip is in it", () => {
    expect(stripPlace(scene, "c", whole(60), "other")).toEqual(stripPlace(scene, "c", whole(60)));
  });
});

describe("canvasPixel", () => {
  it("covers the window once, forwards and backwards", () => {
    const window = { from: 4, to: 8, total: 12 };
    const pixels = (w: typeof window, count: number) =>
      Array.from({ length: count }, (_, led) => canvasPixel(w, count, led));
    expect(pixels(window, 4)).toEqual([4, 5, 6, 7]);
    expect(pixels({ from: 8, to: 4, total: 12 }, 4)).toEqual([7, 6, 5, 4]);
    expect(pixels({ from: 1, to: 2, total: 3 }, 4)).toEqual([1, 1, 1, 1]);
    // mirrored: the pixel as far from the other end
    expect(pixels(mirrorWindow(window), 4)).toEqual([7, 6, 5, 4]);
  });
});
