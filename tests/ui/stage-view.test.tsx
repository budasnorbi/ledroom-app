/** @vitest-environment jsdom */
import { readFileSync } from "fs";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** What the plan (Konva) and the 3D view were last given. */
const { plan, view3d } = vi.hoisted(() => ({
  plan: {} as {
    x: number;
    y: number;
    scaleX: number;
    scaleY: number;
    onDragEnd: (e: unknown) => void;
    /** Drops the strip drawn at this height. */
    drop: Record<number, (e: unknown) => void>;
    /** Clicks the strip drawn at this height. */
    click: Record<number, () => void>;
  },
  view3d: {} as {
    fitCount: number;
    strips: { id: string }[];
    objects: { id: string }[];
    live: { current: Map<string, unknown> };
    /** The strips and objects drawn when the camera was last aimed. */
    aimedAt?: string[];
  }
}));
vi.mock("@render/utils/theme", () => ({
  useThemeColors: () => new Proxy({}, { get: () => "#000" })
}));
vi.mock("@render/components/Stage3D", () => ({
  Stage3D: (props: typeof view3d) => {
    if (props.fitCount !== view3d.fitCount)
      view3d.aimedAt = [...props.strips, ...props.objects].map((s) => s.id);
    Object.assign(view3d, props);
    return null;
  }
}));
vi.mock("react-konva", () => {
  const none = () => null;
  return {
    ...{ Line: none, Rect: none, Shape: none, Text: none },
    Layer: (props: { children?: ReactNode }) => props.children,
    Group: (props: { y: number; onDragEnd: (e: unknown) => void; onClick: () => void }) => {
      (plan.drop ??= {})[props.y] = props.onDragEnd;
      (plan.click ??= {})[props.y] = props.onClick;
      return null;
    },
    Stage: (props: { children?: ReactNode }) => {
      Object.assign(plan, props);
      return props.children;
    }
  };
});

import { LedStageEditor } from "@render/components/LedStageEditor";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { queryClient } from "@render/utils/trpc";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const strip = (id: string, x: number) => ({
  ...{ id, name: id, host: id, mac: null, latencyMs: 0, idle: "off" },
  ...{ x, y: 100, rotation: 0 }
});
const object = (id: string, deviceId: string, x: number) => ({
  ...{ id, name: id, x, y: 1000, rotation: 0 },
  lines: [{ deviceId, start: 0, count: 10, turn: 0 }]
});
/** Two stages, each with a strip on its own and one in an object, far apart on the plan. */
const devices: Record<string, unknown[]> = {
  room: [strip("room-strip", 200), strip("room-wall", 200)],
  club: [strip("club-strip", 2200), strip("club-wall", 2200)]
};
const objects: Record<string, unknown[]> = {
  room: [object("room-box", "room-wall", 200)],
  club: [object("club-box", "club-wall", 2200)]
};
let activeId = "room";
let blockHeight = 400;
let ledCount = 100;
let onSave: (device: object) => object = (device) => device;
let sendFrame: (frame: unknown) => void = () => undefined;

beforeEach(() => {
  activeId = "room";
  blockHeight = 400;
  ledCount = 100;
  onSave = (device) => device;
  delete view3d.aimedAt;
  queryClient.clear();
  const api: Record<string, (input: never) => unknown> = {
    stageList: () => ({ activeId, stages: ["room", "club"].map((id) => ({ id, name: id })) }),
    stageSelect: ({ id }: { id: string }) => void (activeId = id),
    stageObjects: () => objects[activeId],
    wledListDevices: () => devices[activeId],
    wledGetCatalog: () => ({ ledCount, effects: [], segments: [], paletteDefs: {} }),
    wledMeasuredDelays: () => ({}),
    wledUpsertDevice: (device) => onSave(device),
    stripGroups: () => []
  };
  window.electron = {
    onWledLive: (cb: typeof sendFrame) => {
      sendFrame = cb;
      return () => undefined;
    },
    sendTrpcEvent: async ({ procedureName, data }: { procedureName: string; data: string }) =>
      structuredClone(api[procedureName]?.(JSON.parse(data) as never) ?? null)
  } as never;
  globalThis.ResizeObserver = class {
    constructor(private readonly on: (e: unknown[]) => void) {}
    observe = () => this.on([{ contentRect: { width: 800, height: blockHeight } }]);
    unobserve = () => undefined;
    disconnect = () => undefined;
  } as never;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = (view: "plan" | "3d") => {
  localStorage.setItem("ledroom.stage.view", view);
  render(
    <QueryClientProvider client={queryClient}>
      <LedStageEditor />
    </QueryClientProvider>
  );
};
/** Without act(), which would draw changes together that the app draws one after the other. */
const settle = async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  await new Promise((r) => setTimeout(r, 100));
};
const pickClub = async () => {
  await userEvent.click(screen.getByRole("combobox", { name: "Stage" }));
  await userEvent.click(await screen.findByRole("option", { name: "club" }));
  await settle();
};

it("plan: another stage is shown whole, not where the last one was panned to", async () => {
  open("plan");
  await settle();
  const stage = { x: () => 0, y: () => 0, getStage: () => stage };
  act(() => plan.onDragEnd({ target: stage })); // panned to the plan's top left corner
  await settle();
  expect(plan.x).toBeCloseTo(0);
  await pickClub();
  const clubX = 2200 * plan.scaleX + plan.x;
  expect(clubX).toBeGreaterThan(0);
  expect(clubX).toBeLessThan(800);
});

it("3D: the camera is aimed at another stage's strips once they are drawn", async () => {
  open("3d");
  await settle();
  await pickClub();
  expect(view3d.aimedAt).toEqual(["club-strip", "club-wall", "club-box"]);
});

it("a strip that lost its power goes dark on the stage", async () => {
  useWavesurferStore.setState({ stripsOn: true });
  open("3d");
  await settle();
  const now = vi.spyOn(performance, "now");
  sendFrame({ deviceId: "room-strip", width: 1, height: 1, rgb: new Uint8Array([255, 0, 0]) });
  await settle();
  expect(view3d.live.current.has("room-strip")).toBe(true);
  const later = performance.now() + 5000;
  now.mockReturnValue(later);
  await settle();
  expect(view3d.live.current.has("room-strip")).toBe(false);
});

it("plan: a strip longer than a flat block is high fits into it whole", async () => {
  blockHeight = 120;
  devices.tall = [{ ...strip("tall", 1200), y: 600, rotation: 90 }]; // 100 LEDs: 400 px
  objects.tall = [];
  activeId = "tall";
  open("plan");
  await settle();
  const ends = [400, 800].map((y) => y * plan.scaleY + plan.y);
  expect(ends[0]).toBeGreaterThan(0);
  expect(ends[1]).toBeLessThan(120);
});

it("plan: the view stays where it is when a strip is dragged nearer to a long one", async () => {
  blockHeight = 120;
  devices.wide = [
    { ...strip("upright", 1200), y: 600, rotation: 90 },
    { ...strip("below", 1200), y: 1100 }
  ];
  objects.wide = [];
  activeId = "wide";
  open("plan");
  await settle();
  const before = { scale: plan.scaleX, x: plan.x, y: plan.y };
  act(() => plan.drop[1100]({ target: { x: () => 1200, y: () => 700 } }));
  expect({ scale: plan.scaleX, x: plan.x, y: plan.y }).toEqual(before);
});

it("strips added next to one as high as the plan do not lie on each other", async () => {
  const saved: { x: number; y: number }[] = [];
  devices.full = [{ ...strip("full", 1200), y: 600, rotation: 90 }];
  objects.full = [];
  ledCount = 300; // 1200 px
  activeId = "full";
  onSave = (device) => {
    const made = { ...device, id: `new${saved.length}` };
    saved.push(made as never);
    devices.full = [...devices.full, made];
    return made;
  };
  open("plan");
  await settle();
  await userEvent.click(screen.getByRole("button", { name: "Edit stage" }));
  for (let i = 0; i < 3; i++) {
    await userEvent.click(screen.getByRole("button", { name: "+ Add strip" }));
    await userEvent.type(screen.getByPlaceholderText(/or IP/), "10.0.0.1");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await settle();
  }
  expect(saved).toHaveLength(3);
  expect(new Set(saved.map((s) => s.y)).size).toBe(3);
});

it("a long strip at the plan's edge turned upright and further hangs at the edge again", async () => {
  let last = { x: 0, y: 0 };
  onSave = (device) => {
    last = device as typeof last;
    devices.edge = [device];
    return device;
  };
  devices.edge = [strip("edge", 1200)];
  objects.edge = [];
  ledCount = 300; // 1200 px, as high as the plan
  activeId = "edge";
  open("plan");
  await settle();
  await userEvent.click(screen.getByRole("button", { name: "Edit stage" }));
  act(() => plan.click[100]());
  const turn = async (deg: string) => {
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Rotation" }), deg);
    await settle();
  };
  await turn("90");
  expect(last.y).toBe(600);
  await turn("180");
  expect(last).toMatchObject({ x: 1200, y: 100 });
});

it("an emptied strip address shows the saved one again", async () => {
  open("plan");
  await settle();
  act(() => plan.click[100]());
  const host = screen.getByRole<HTMLInputElement>("textbox", { name: "IP / host" });
  await userEvent.clear(host);
  await userEvent.tab();
  expect(host.value).toBe("room-strip");
});

it("an emptied Offset stays empty, so a typed number has no 0 in front", async () => {
  devices.late = [{ ...strip("late", 200), latencyMs: 35 }];
  objects.late = [];
  activeId = "late";
  onSave = (device) => {
    devices.late = [device];
    return device;
  };
  open("plan");
  await settle();
  act(() => plan.click[100]());
  const offset = screen.getByDisplayValue<HTMLInputElement>("35");
  await userEvent.clear(offset);
  await settle();
  expect(offset.value).toBe("");
});

it("the stage's texts are readable on its dark background in both themes", () => {
  const css = readFileSync("src/frontend/style.css", "utf8");
  const light = (token: string) => {
    const hex = [...css.matchAll(new RegExp(`${token}: #(\\w{6})`, "g"))].map((m) => m[1]);
    expect(hex.length).toBeGreaterThan(0);
    return hex.map((h) => {
      const [r, g, b] = [0, 2, 4]
        .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    });
  };
  const contrast =
    (Math.min(...light("--stage-muted")) + 0.05) / (Math.max(...light("--stage-bg")) + 0.05);
  expect(contrast).toBeGreaterThan(4.5);
});
