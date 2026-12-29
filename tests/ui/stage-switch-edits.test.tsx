/** @vitest-environment jsdom */
import { execFileSync } from "child_process";
import fs from "fs";
import { performance as clock } from "perf_hooks";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "", isPackaged: false } }));
vi.mock("@render/utils/theme", () => ({
  useThemeColors: () => new Proxy({}, { get: () => "#000" })
}));
vi.mock("@render/components/Stage3D", () => ({ Stage3D: () => null }));
// Konva without a canvas: a draggable group is a button whose click ends a drag at 200, 200
vi.mock("react-konva", () => {
  const box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const none = () => null;
  return {
    ...{ Stage: box, Line: none, Rect: none, Shape: none, Text: none },
    Layer: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    Group: ({ onDragEnd }: { onDragEnd?: (e: unknown) => void }) => (
      <button
        data-testid="shape"
        onClick={() => onDragEnd?.({ target: { x: () => 200, y: () => 200 } })}
      />
    )
  };
});

import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import type { Region, WledDevice } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import { LedStageEditor } from "@render/components/LedStageEditor";
import { queryClient } from "@render/utils/trpc";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PYTHON } from "../python";

afterEach(cleanup);

function ledSetUp(canStream: boolean) {
  const sent: string[] = [];
  let found: (strip: { host: string; mac: string }) => void = () => undefined;
  const wled = {
    connect: () => undefined,
    forget: () => undefined,
    setLive: () => undefined,
    canStream: () => canStream,
    canStreamAhead: () => false,
    streamSegments: () => undefined,
    cachedCatalog: () => undefined,
    savedLedCount: () => 100,
    takesWindows: () => false,
    segmentOff: (d: WledDevice, id: number) => sent.push(`off ${d.name} ${id}`),
    segmentsOffNow: async (host: string, ids: number[]) =>
      void ids.forEach((id) => sent.push(`off ${host} ${id}`)),
    applySegment: (d: WledDevice, id: number) => sent.push(`lit ${d.name} ${id}`),
    ownSegmentIds: () => [0],
    measuredDelayMs: () => 0,
    onLive: () => undefined,
    onCatalogChanged: () => undefined,
    onSegments: () => undefined,
    onOwnSegmentsChanged: () => undefined
  };
  const led = new LedService(
    new TransportService(),
    new InMemoryTimelineRepository(),
    wled as never,
    { onFound: (l: typeof found) => void (found = l) } as never,
    new LayerSegments(wled as never)
  );
  const add = (name: string, mac: string | null = name) =>
    led.upsertDevice({
      ...{ name, host: name, mac, latencyMs: 0, idle: "off", x: 100, y: 100, rotation: 0 }
    } as never);
  const region = (id: string, startMs: number, endMs: number, stripGroup?: string) =>
    led.upsertRegion({
      ...{ id, songId: "s", label: id, startMs, endMs, stripGroup },
      effect: { ...DEFAULT_WLED_EFFECT, fx: 1 }
    } as Region);
  return { led, sent, add, region, find: (s: { host: string; mac: string }) => found(s) };
}

function openEditor(api: Record<string, (input: never) => unknown>) {
  queryClient.clear();
  window.electron = {
    onWledLive: () => () => undefined,
    sendTrpcEvent: async ({ procedureName, data }: { procedureName: string; data: string }) => {
      // a strip that is off: its LED count takes seconds
      if (procedureName === "wledGetCatalog") return new Promise(() => undefined);
      await new Promise((r) => setTimeout(r, 2));
      return structuredClone(api[procedureName]?.(JSON.parse(data) as never) ?? null);
    }
  } as never;
  globalThis.ResizeObserver = class {
    constructor(private readonly on: (e: unknown[]) => void) {}
    observe = () => this.on([{ contentRect: { width: 800, height: 400 } }]);
    unobserve = () => undefined;
    disconnect = () => undefined;
  } as never;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

  render(
    <QueryClientProvider client={queryClient}>
      <LedStageEditor />
    </QueryClientProvider>
  );
}

// --- the stage editor while another stage loads ---

it("a drag right after picking another stage does not change that stage", async () => {
  const { led, add } = ledSetUp(true);
  const strip = add("room-strip");
  const object = (id: string, deviceId: string) => ({
    ...{ id, name: id, x: 100, y: 100, rotation: 0 },
    lines: [{ deviceId, start: 0, count: 10, turn: 0 }]
  });
  led.saveStageObjects([object("room-box", strip.id)] as never);
  const room = led.listStages().activeId;
  const club = led.createStage("Club").id;
  const clubStrip = add("club-strip");
  led.saveStageObjects([object("club-box", clubStrip.id)] as never);
  led.selectStage(room);

  const api: Record<string, (input: never) => unknown> = {
    stageList: () => led.listStages(),
    stageSelect: ({ id }: { id: string }) => led.selectStage(id),
    stageObjects: () => led.getStageObjects(),
    stageSaveObjects: ({ objects }: { objects: never }) => led.saveStageObjects(objects),
    wledListDevices: () => led.listDevices(),
    wledMeasuredDelays: () => ({}),
    stripGroups: () => []
  };
  openEditor(api);
  await vi.waitFor(() => expect(screen.getAllByTestId("shape")).toHaveLength(1));
  await userEvent.click(screen.getByRole("combobox", { name: "Stage" }));
  await userEvent.click(await screen.findByRole("option", { name: "Club" }));
  await act(() => new Promise((r) => setTimeout(r, 200)));
  expect(led.listStages().activeId).toBe(club);
  // the room is still what is drawn
  const [shape] = screen.queryAllByTestId("shape");
  if (shape) act(() => shape.click());
  await act(() => new Promise((r) => setTimeout(r, 1200)));
  expect(led.getStageObjects().map((o) => o.id)).toEqual(["club-box"]);
});

it("a refused save puts the objects back, so that the next one is not refused too", async () => {
  const { led, add } = ledSetUp(true);
  const lines = [{ deviceId: add("strip").id, start: 0, count: 10, turn: 0 }];
  const object = (id: string) => ({ id, name: id, x: 100, y: 100, rotation: 0, lines });
  led.saveStageObjects([object("one"), object("two")] as never);
  let saves = 0;
  openEditor({
    stageList: () => led.listStages(),
    stageObjects: () => led.getStageObjects(),
    stageSaveObjects: ({ objects }: { objects: never }) => {
      if (saves++ === 0) throw new Error("refused");
      return led.saveStageObjects(objects);
    },
    wledListDevices: () => led.listDevices(),
    wledMeasuredDelays: () => ({}),
    stripGroups: () => []
  });
  await vi.waitFor(() => expect(screen.getAllByTestId("shape")).toHaveLength(2));
  act(() => screen.getAllByTestId("shape")[0].click());
  await act(() => new Promise((r) => setTimeout(r, 100)));
  expect(saves).toBe(1);
  act(() => screen.getAllByTestId("shape")[1].click());
  await vi.waitFor(() => expect(saves).toBe(2));
  await act(() => new Promise((r) => setTimeout(r, 50)));
  const [one, two] = led.getStageObjects();
  expect(one).toMatchObject({ x: 100, y: 100 });
  expect(two.x).not.toBe(100);
});

// --- Home Assistant's light after a long pause ---

it("paused for over 30 s, a click on a region of other strips leaves this strip's light alone", () => {
  let now = 100_000;
  vi.spyOn(clock, "now").mockImplementation(() => now);
  const { led, sent, add, region } = ledSetUp(true);
  const a = add("A");
  add("B");
  led.saveStripGroups([{ id: "g", name: "left" }] as never, [], { [a.id]: ["g"] });
  led.loadSong("s", { bpm: 120, startOffsetMs: 0, beats: [] } as never);
  region("both", 0, 1000);
  region("left", 2000, 3000, "g");
  led.previewAt(500);
  expect(sent).toEqual(["lit A 0", "lit B 0"]);
  sent.length = 0;
  now += 60_000; // B plays a Home Assistant scene
  led.previewAt(2500);
  expect(sent).toEqual(["lit A 0"]);
});

it("a plain WLED strip whose MAC a scan learns while paused still goes off after the preview", () => {
  let now = 100_000;
  vi.spyOn(clock, "now").mockImplementation(() => now);
  const { led, sent, add, region, find } = ledSetUp(false);
  add("P", null); // typed in by its address
  led.loadSong("s", { bpm: 120, startOffsetMs: 0, beats: [] } as never);
  region("r", 0, 1000);
  led.previewAt(500);
  expect(sent).toEqual(["lit P 0"]);
  now += 60_000;
  find({ host: "P", mac: "m" });
  led.endPreview();
  expect(sent.at(-1)).toBe("off P 0");
});

// --- show generator: notes half a beat apart ---

it.each([500, 468.75, 60000 / 126])("spikes() flashes on every eighth note, beat %d ms", (beat) => {
  const source = fs.readFileSync("tools/show-gen/make_show.py", "utf8").replace(/\r/g, "");
  const def = (name: string) =>
    new RegExp(`^def ${name}\\(.*?(?=\\n\\n\\n)`, "ms").exec(source)![0];
  const out = execFileSync(PYTHON, [
    "-c",
    `import json
BEAT = [i * ${beat} for i in range(9)]; N = 9; END_MS = 9 * ${beat}; OFFSET = 10
${["beat_ms", "kf", "slot_ms", "spikes"].map(def).join("\n")}
print(json.dumps(spikes(0, 8, list(range(0, 32, 2)), 255)))`
  ]);
  const lit = (JSON.parse(String(out)) as { t: number; v: number }[]).filter((k) => k.v > 0);
  expect(lit).toHaveLength(16);
});
