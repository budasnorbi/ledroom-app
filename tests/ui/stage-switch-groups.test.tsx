/** @vitest-environment jsdom */
import fs from "fs";
import os from "os";
import path from "path";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "", isPackaged: false } }));
vi.mock("@render/utils/theme", () => ({
  useThemeColors: () => new Proxy({}, { get: () => "#000" })
}));
vi.mock("@render/components/Stage3D", () => ({ Stage3D: () => null }));
vi.mock("react-konva", () => {
  const box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const none = () => null;
  return {
    ...{ Stage: box, Line: none, Rect: none, Shape: none, Text: none, Group: box },
    Layer: ({ children }: { children?: ReactNode }) => <div>{children}</div>
  };
});

import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import { StripGroupSchema } from "@backend/nest/features/led/led.schemas";
import type { Region } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import { LedStageEditor } from "@render/components/LedStageEditor";
import { StripGroupsDialog } from "@render/components/StripGroupsDialog";
import { queryClient } from "@render/utils/trpc";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function ledSetUp() {
  const wled = {
    connect: () => undefined,
    forget: () => undefined,
    setLive: () => undefined,
    canStream: () => true,
    canStreamAhead: () => false,
    streamSegments: () => undefined,
    cachedCatalog: () => undefined,
    savedLedCount: () => 100,
    takesWindows: () => false,
    segmentOff: () => undefined,
    segmentsOffNow: async () => undefined,
    applySegment: () => undefined,
    ownSegmentIds: () => [0],
    measuredDelayMs: () => 0,
    onLive: () => undefined,
    onCatalogChanged: () => undefined,
    onSegments: () => undefined,
    onOwnSegmentsChanged: () => undefined
  };
  const repo = new InMemoryTimelineRepository();
  const led = new LedService(
    new TransportService(),
    repo,
    wled as never,
    { onFound: () => undefined } as never,
    new LayerSegments(wled as never)
  );
  return { led, repo };
}

it("Groups opened while another stage loads and saved after it does not overwrite that stage", async () => {
  const { led } = ledSetUp();
  const add = (name: string) =>
    led.upsertDevice({
      ...{ name, host: name, mac: name, latencyMs: 0, idle: "off", x: 100, y: 100, rotation: 0 }
    } as never);
  const object = (id: string, deviceId: string) => ({
    ...{ id, name: id, x: 100, y: 100, rotation: 0 },
    lines: [{ deviceId, start: 0, count: 10, turn: 0 }]
  });
  led.saveStageObjects([object("room-box", add("room-strip").id)] as never);
  const room = led.listStages().activeId;
  const club = led.createStage("Club").id;
  led.saveStageObjects([object("club-box", add("club-strip").id)] as never);
  led.selectStage(room);

  const api: Record<string, (input: never) => unknown> = {
    stageList: () => led.listStages(),
    stageSelect: ({ id }: { id: string }) => led.selectStage(id),
    stageObjects: () => led.getStageObjects(),
    stageSaveGroups: ({ groups, objects, strips }: Record<string, never>) =>
      led.saveStripGroups(groups, objects, strips),
    wledListDevices: () => led.listDevices(),
    wledMeasuredDelays: () => ({}),
    stripGroups: () => led.getStripGroups()
  };
  window.electron = {
    onWledLive: () => () => undefined,
    sendTrpcEvent: async ({ procedureName, data }: { procedureName: string; data: string }) => {
      // a strip that is off: its LED count takes seconds
      if (procedureName === "wledGetCatalog") return new Promise(() => undefined);
      await new Promise((r) => setTimeout(r, 2));
      return structuredClone(
        api[procedureName]?.((data ? JSON.parse(data) : undefined) as never) ?? null
      );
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
  await vi.waitFor(() => expect(queryClient.isFetching()).toBeGreaterThan(0));
  await act(() => new Promise((r) => setTimeout(r, 100)));
  const edit = screen.queryByRole("button", { name: /edit|set ?up/i });
  if (edit) await userEvent.click(edit);
  await userEvent.click(screen.getByRole("combobox", { name: "Stage" }));
  await userEvent.click(await screen.findByRole("option", { name: "Club" }));
  // the club's strip is still being asked for: the room is drawn
  await userEvent.click(screen.getByRole("button", { name: "Groups" }));
  await act(() => new Promise((r) => setTimeout(r, 1500))); // the club is shown by now
  expect(led.listStages().activeId).toBe(club);
  const saveButton = screen.queryByRole("button", { name: "Save" });
  if (saveButton) await userEvent.click(saveButton);
  await act(() => new Promise((r) => setTimeout(r, 200)));
  expect(led.getStageObjects().map((o) => o.id)).toEqual(["club-box"]);
});

it("takes no more of a group's name than can be saved", async () => {
  queryClient.clear();
  window.electron = {
    sendTrpcEvent: async () => [{ id: "g", name: "Left", onStage: true }]
  } as never;
  render(
    <QueryClientProvider client={queryClient}>
      <StripGroupsDialog objects={[]} strips={[]} onClose={() => undefined} />
    </QueryClientProvider>
  );
  const name = await screen.findByLabelText<HTMLInputElement>("Group name");
  await userEvent.type(name, "x".repeat(70));
  expect(StripGroupSchema.safeParse({ id: "g", name: name.value }).success).toBe(true);
});

it("a generated fill moved and put back with Ctrl+Z still counts as not edited", async () => {
  const { led, repo } = ledSetUp();
  // rekordbox's grid at 127 BPM: whole ms, as the generator gets it
  const offsets = Array.from({ length: 33 }, (_, i) => Math.round((i * 60000) / 127));
  const fill = {
    ...{ id: "fill", songId: "s", label: "Fill", startMs: offsets[4], endMs: offsets[8] },
    // make_show.py place(): beats / periodFit
    effect: {
      ...DEFAULT_WLED_EFFECT,
      fx: 1,
      fxName: "Fest Fill Up",
      clock: true,
      periodFit: 1,
      period: 4
    }
  } as Region;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-")), "show.json");
  fs.writeFileSync(
    file,
    JSON.stringify({ songId: "s", palette: null, regions: [fill], reasons: [], design: {} })
  );
  const argv = process.argv;
  const db = async (...args: string[]) => {
    const out: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((s) => void out.push(String(s)));
    vi.resetModules();
    const { SqliteTimelineRepository } = await import("@backend/nest/features/led/timeline.sqlite");
    vi.spyOn(SqliteTimelineRepository, "tryOpen").mockReturnValue(repo as never);
    process.argv = ["node", "db.cjs", "test.db", ...args];
    await import("../../tools/show-gen/db");
    process.argv = argv;
    log.mockRestore();
    return out.join("\n");
  };
  await db("write", file);
  led.loadSong("s", {
    bpm: 127,
    startOffsetMs: 0,
    encoderDelayMs: 0,
    beats: offsets.map((offsetMs, i) => ({ offsetMs, bpm: 127, beatWithinBar: (i % 4) + 1 }))
  } as never);
  expect(JSON.parse(await db("untouched"))).toEqual(["s"]); // control: opened only
  const [before] = led.listRegions("s"); // the editor's store and undo snapshot
  led.upsertRegion({ ...before, startMs: offsets[8], endMs: offsets[12] }); // the drag
  led.upsertRegion(before); // Ctrl+Z (setHistoryApplier)
  expect(JSON.parse(await db("untouched"))).toEqual(["s"]);
});
