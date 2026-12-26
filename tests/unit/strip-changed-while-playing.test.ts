/* eslint-disable @typescript-eslint/no-explicit-any -- a fake socket */
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import { WledClient } from "@backend/nest/features/led/wled.client";
import type { WledDiscovery } from "@backend/nest/features/led/wled.discovery";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** Commands each strip got (WebSocket), oldest first; nothing leaves the process. */
let got: { host: string; msg: any }[] = [];
let sockets: FakeSocket[] = [];

class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  binaryType = "";
  host: string;
  private listeners: Record<string, ((e: any) => void)[]> = {};
  constructor(url: string) {
    this.host = new URL(url).host;
    sockets.push(this);
  }
  addEventListener(type: string, l: (e: any) => void) {
    (this.listeners[type] ??= []).push(l);
  }
  emit(type: string, e: unknown = {}) {
    for (const l of this.listeners[type] ?? []) l(e);
  }
  send(body: string) {
    got.push({ host: this.host, msg: JSON.parse(body) });
  }
  close() {
    this.readyState = 3;
  }
  /** Plain WLED: its state has no `fudp`, so it takes JSON only. */
  open() {
    this.readyState = 1;
    this.emit("open");
    this.emit("message", {
      data: JSON.stringify({ state: { seg: [{ id: 0, start: 0, stop: 60 }] } })
    });
  }
}

const PLACE = { mac: null, latencyMs: 0, idle: "off" as const, x: 0, y: 0, rotation: 0 };
let wled: WledClient;
let led: LedService;

beforeEach(() => {
  got = [];
  sockets = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
  wled = new WledClient();
  const timeline = new InMemoryTimelineRepository();
  timeline.upsertRegion({
    id: "r1",
    songId: "s",
    label: "r1",
    startMs: 0,
    endMs: 60_000,
    effect: { ...DEFAULT_WLED_EFFECT, fx: 2 }
  });
  const discovery = { onFound: () => () => {} } as unknown as WledDiscovery;
  led = new LedService(new TransportService(), timeline, wled, discovery, new LayerSegments(wled));
  led.loadSong("s", { bpm: 120, beats: [], startOffsetMs: 0, totalBeats: 0, encoderDelayMs: 0 });
});
afterEach(() => {
  led.onModuleDestroy();
  wled.onModuleDestroy();
  vi.unstubAllGlobals();
});

const connected = (host: string) => sockets.filter((s) => s.host === host && s.readyState < 3);
/** Scheduler ticks well past any send interval, still inside the region. */
const playOn = () => new Promise((resolve) => setTimeout(resolve, 200));
const segsOf = (host: string) => got.filter((g) => g.host === host).flatMap((g) => g.msg.seg ?? []);

it("control: a plain strip gets the region at play, not reversed", () => {
  led.upsertDevice({ ...PLACE, name: "A", host: "10.0.0.1" });
  sockets.at(-1)!.open();
  led.play(1000);
  expect(segsOf("10.0.0.1").at(-1)).toMatchObject({ fx: 2, on: true, rev: false });
});

it("Flip switched on while a region plays reaches a plain strip", async () => {
  const a = led.upsertDevice({ ...PLACE, name: "A", host: "10.0.0.1" });
  sockets.at(-1)!.open();
  led.play(1000);
  led.upsertDevice({ ...a, flip: true });
  await playOn();
  expect(segsOf("10.0.0.1").at(-1)).toMatchObject({ rev: true });
});

it("a delay set by ear while a region plays moves a plain strip's clock", async () => {
  const a = led.upsertDevice({ ...PLACE, name: "A", host: "10.0.0.1" });
  sockets.at(-1)!.open();
  led.upsertRegion({
    id: "r1",
    songId: "s",
    label: "r1",
    startMs: 0,
    endMs: 60_000,
    effect: { ...DEFAULT_WLED_EFFECT, fx: 2, clock: true, period: 1 }
  });
  led.play(1000);
  got = [];
  led.upsertDevice({ ...a, latencyMs: 500 });
  await playOn();
  expect(got.find((g) => g.msg.tb)?.msg.tb).toBeGreaterThanOrEqual(1500);
});

it("a plain strip given its new address while a region plays lights up there", async () => {
  const a = led.upsertDevice({ ...PLACE, name: "A", host: "10.0.0.1" });
  sockets.at(-1)!.open();
  led.play(1000);
  led.upsertDevice({ ...a, host: "10.0.0.9" });
  connected("10.0.0.9")[0].open();
  await playOn();
  expect(segsOf("10.0.0.9")).toContainEqual(expect.objectContaining({ fx: 2, on: true }));
});

/** The strips answer over HTTP too. */
const answerHttp = () =>
  vi.stubGlobal("fetch", async (url: string) => {
    const seg = [{ id: 0, start: 0, stop: 60 }];
    const json = async () => {
      if (url.endsWith("/si"))
        return { state: { seg }, info: { name: "x", ver: "1", leds: { count: 60 } } };
      if (url.includes("palx")) return { m: 0, p: {} };
      return url.endsWith("/eff") ? ["Solid", "Blink", "Breathe"] : [];
    };
    return { ok: true, status: 200, json };
  });
/** The strip's socket closes and is opened again; what it gets after that is in `got`. */
const dropLink = async (host: string) => {
  const old = connected(host)[0];
  old.readyState = 3;
  old.emit("close");
  await vi.waitFor(() => expect(connected(host)).toHaveLength(1), 3000);
};

it("a plain strip that restarted while a region plays gets it again", async () => {
  answerHttp();
  led.upsertDevice({ ...PLACE, name: "A", host: "10.0.0.1" });
  sockets.at(-1)!.open();
  led.play(1000);
  await playOn();
  await dropLink("10.0.0.1");
  got = [];
  connected("10.0.0.1")[0].open();
  await playOn();
  expect(segsOf("10.0.0.1").filter((s) => s.fx === 2 && s.on)).toHaveLength(1);
});

it("a strip back from a WiFi drop gets the frame picked while it was gone", async () => {
  answerHttp();
  led.upsertDevice({ ...PLACE, name: "A", host: "10.0.0.1" });
  sockets.at(-1)!.open();
  await playOn();
  await dropLink("10.0.0.1");
  led.previewAt(1000); // no socket yet: the command is lost with the strip
  got = [];
  connected("10.0.0.1")[0].open();
  await playOn();
  expect(segsOf("10.0.0.1")).toContainEqual(expect.objectContaining({ fx: 2, on: true }));
});

it("the live view goes on after a quick switch to another stage and back", () => {
  const a = led.upsertDevice({ ...PLACE, name: "A", host: "10.0.0.1" });
  sockets.at(-1)!.open();
  led.setLiveDevices([a.id]); // the stage view asks for its strips' colors once
  expect(got.at(-1)!.msg).toEqual({ lv: true });
  const first = led.listStages().activeId;
  led.createStage("Club");
  led.selectStage(first); // before the stage view showed "Club": it asks for nothing new
  got = [];
  const [socket] = connected("10.0.0.1");
  socket.open();
  expect(led.deviceHealth()[0].liveView).toBe(true);
  expect(got).toContainEqual({ host: "10.0.0.1", msg: { lv: true } });
});
