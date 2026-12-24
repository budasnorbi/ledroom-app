/** @vitest-environment jsdom */
import type { Keyframe } from "@backend/nest/features/led/led.types";
import { anchored } from "@render/components/curve-lanes/curve-keys";
import { laneScale } from "@render/components/curve-lanes/lane-params";
import { RegionCurve } from "@render/components/curve-lanes/RegionCurve";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ComponentProps, useRef, useState } from "react";
import { afterEach, expect, it } from "vitest";

/** One lane of an 8 s region, 100 px a second, times snapping to 500 ms. */
type Props = ComponentProps<typeof RegionCurve>;
const LEN = 8000;
Element.prototype.setPointerCapture ??= () => undefined;
afterEach(cleanup);

function lane(param: Props["param"], start: Keyframe[]) {
  const now: { keys: Keyframe[]; pick?: Parameters<Props["onPickColor"]>[0] } = { keys: start };
  const Host = () => {
    const svg = useRef<SVGSVGElement>(null);
    const [keys, setKeys] = useState(() => anchored(start, LEN, false));
    now.keys = keys;
    const part = {
      region: { id: "r", songId: "s", startMs: 0, endMs: LEN, automation: { [param]: keys } },
      keys,
      curved: true,
      caption: "",
      x0: 0,
      x1: 800,
      keyX: (k: Keyframe) => k.t / 10,
      timeAt: (x: number, free: boolean) => (free ? x * 10 : Math.round(x / 50) * 500),
      subXs: [],
      beatXs: [],
      barXs: [],
      beatTimes: [],
      onChange: (next: Keyframe[]) => setKeys(anchored(next, LEN, false)),
      onRemove: () => undefined,
      setConstant: () => undefined
    } as unknown as Props["part"];
    return (
      <svg ref={svg}>
        <RegionCurve
          param={param}
          part={part}
          scale={laneScale(param)}
          width={800}
          svgRef={svg}
          selected
          onSelect={() => undefined}
          onPickColor={(pick) => (now.pick = pick)}
          selectedPoint={null}
          onSelectPoint={() => undefined}
        />
      </svg>
    );
  };
  return { now, container: render(<Host />).container };
}

it("recolors the point a double click snaps to instead of adding one beside it", () => {
  const blue: [number, number, number] = [0, 0, 255];
  const { now, container } = lane("col0", [
    { t: 0, v: blue, bend: 0 },
    { t: 2000, v: blue, bend: 0 }
  ]);
  const count = now.keys.length;
  fireEvent.doubleClick(container.querySelector("rect")!, { clientX: 201, clientY: 30 });
  act(() => now.pick!.apply([255, 0, 0]));
  expect(now.keys).toHaveLength(count);
  expect(now.keys.find((k) => k.t === 2000)!.v).toEqual([255, 0, 0]);
});

it("leaves a point where it is when the mouse trembles in a click", () => {
  const { now, container } = lane("sx", [
    { t: 0, v: 10, bend: 0 },
    { t: 2130, v: 103, bend: 0 }
  ]);
  const y = laneScale("sx").toY(103);
  const point = container.querySelector('[data-point="1"]')!;
  const fire = (on: EventTarget, type: string, clientX: number) =>
    act(() => {
      const event = new MouseEvent(type, { bubbles: true, clientX, clientY: y, button: 0 });
      on.dispatchEvent(Object.assign(event, { pointerId: 1 }));
    });
  fire(point, "pointerdown", 213);
  fire(point, "pointermove", 214);
  expect(now.keys[1]).toMatchObject({ t: 2130, v: 103 });
  fire(point, "pointermove", 263);
  fire(window, "pointerup", 263);
  expect(now.keys[1].t).toBe(2500);
});
