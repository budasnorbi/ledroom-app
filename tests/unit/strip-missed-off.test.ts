/* eslint-disable @typescript-eslint/no-explicit-any -- a fake strip */
import { Logger } from "@nestjs/common";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { WledDeviceInputSchema } from "@backend/nest/features/led/led.schemas";
import { LedService } from "@backend/nest/features/led/led.service";
import type { Region, WledDevice } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import { WledClient } from "@backend/nest/features/led/wled.client";
import { performance as clock } from "perf_hooks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** One strip on the network, as WLED answers. Nothing leaves the process. */
const strip = {
  host: "10.0.0.1",
  away: false,
  busy: false,
  fest: false,
  bootAt: 0,
  /** Answer time of a state POST (ms). */
  slowMs: 5,
  seg: {} as any,
  /** Every state command that reached it. */
  got: [] as any[],
  take(msg: any) {
    this.got.push(msg);
    for (const s of msg.seg ?? []) if (s.id === 0) Object.assign(this.seg, s);
  }
};
const HA = { id: 0, start: 0, stop: 60, on: true, fx: 0, sx: 1, ix: 2, pal: 3, bri: 90 };
let sockets: FakeSocket[] = [];

class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  binaryType = "";
  /** The strip was away while this was open: it closes on the next thing sent. */
  dead = false;
  private listeners: Record<string, ((e: any) => void)[]> = {};
  constructor(readonly url: string) {
    sockets.push(this);
    setTimeout(() => {
      if (this.readyState) return;
      if (strip.away || new URL(url).host !== strip.host) return this.drop();
      this.readyState = 1;
      this.emit("open");
      const state = { seg: [strip.seg], ...(strip.fest && { fudp: 21324 }) };
      this.emit("message", { data: JSON.stringify({ state }) });
    }, 5);
  }
  addEventListener(type: string, l: (e: any) => void) {
    (this.listeners[type] ??= []).push(l);
  }
  emit(type: string, e: unknown = {}) {
    for (const l of this.listeners[type] ?? []) l(e);
  }
  drop() {
    this.readyState = 3;
    this.emit("close");
  }
  send(body: string) {
    if (strip.away) return;
    if (this.dead) return void setTimeout(() => this.drop(), 1);
    const answer = (data: string) =>
      setTimeout(() => this.readyState === 1 && this.emit("message", { data }), 2);
    if (body === "ping") return void answer("pong");
    if (strip.busy) return void answer('{"error":3}');
    strip.take(JSON.parse(body));
    answer('{"success":true}');
  }
  close() {
    this.readyState = 3;
  }
}

const PLACE = { mac: "aabbcc", latencyMs: 0, idle: "off" as const, x: 0, y: 0, rotation: 0 };
let wled: WledClient;
let led: LedService;
let device: WledDevice;
let found: (d: any) => void;

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const region = (id: string, startMs: number, endMs: number) =>
  ({
    id,
    songId: "s",
    label: id,
    startMs,
    endMs,
    effect: { ...DEFAULT_WLED_EFFECT, fx: 2, bri: 200 }
  }) as Region;
const leave = () => {
  strip.away = true;
  for (const s of sockets) s.dead = true;
};
const lit = () => strip.seg.on;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(clock, "now").mockImplementation(() => Date.now());
  for (const level of ["log", "warn", "debug"] as const)
    vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  sockets = [];
  Object.assign(strip, { host: "10.0.0.1", away: false, busy: false, fest: false, slowMs: 5 });
  Object.assign(strip, { bootAt: Date.now() - 3600_000, seg: { ...HA }, got: [] });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", async (url: string, init?: any) => {
    const { host, pathname } = new URL(url);
    const gone = () => strip.away || host !== strip.host;
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    if (!gone()) await wait(init?.body ? strip.slowMs : 5);
    if (gone()) {
      await wait(3000);
      throw new Error("timeout");
    }
    if (strip.busy) return { ok: false, status: 503 };
    if (init?.body) strip.take(JSON.parse(init.body));
    const uptime = Math.floor((Date.now() - strip.bootAt) / 1000);
    const info = { name: "x", ver: "16.0.1", mac: "aabbcc", uptime, leds: { count: 60 } };
    const json = structuredClone(
      pathname.endsWith("/si")
        ? { state: { on: true, seg: [strip.seg] }, info }
        : pathname.endsWith("/eff")
          ? ["Solid", "Blink", "Breathe"]
          : pathname.endsWith("/palx")
            ? { m: 0, p: {} }
            : []
    );
    return { ok: true, status: 200, json: async () => json };
  });
  wled = new WledClient();
  // the state stream and its probes: answered while the strip is there
  (wled as any).udp = {
    send: (b: Buffer) => {
      if (strip.away || b.toString("latin1", 0, 4) !== "LRP1") return;
      const reply = Buffer.alloc(14);
      b.copy(reply);
      setTimeout(() => (wled as any).readPingReply(reply), 2);
    },
    close: () => undefined
  };
  const timeline = new InMemoryTimelineRepository();
  timeline.upsertRegion(region("a", 0, 60_000));
  const discovery = { onFound: (l: any) => ((found = l), () => {}) } as never;
  led = new LedService(new TransportService(), timeline, wled, discovery, new LayerSegments(wled));
  led.loadSong("s", { bpm: 120, beats: [], startOffsetMs: 0, totalBeats: 0, encoderDelayMs: 0 });
});
afterEach(() => {
  led.onModuleDestroy();
  wled.onModuleDestroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The strip is there and shows the region of the song playing. */
const playing = async (fest = false) => {
  strip.fest = fest;
  device = led.upsertDevice({ ...PLACE, name: "A", host: strip.host });
  await wait(2000);
  led.play(1000);
  await wait(3000);
  if (!fest) expect(strip.seg).toMatchObject({ on: true, fx: 2, bri: 200 });
};

it("goes off when the computer sleeps, and lights again on waking only while the song plays", async () => {
  await playing();
  void led.shutdown();
  await wait(3000);
  expect(lit()).toBe(false);
  led.wake();
  await wait(1000);
  expect(strip.seg).toMatchObject({ on: true, fx: 2 });
  led.pause();
  await wait(1000);
  void led.shutdown();
  led.wake();
  await wait(3000);
  expect(lit()).toBe(false);
});

it("a plain strip out of WiFi at the pause goes off once it is back", async () => {
  await playing();
  leave();
  await wait(1000);
  led.pause();
  await wait(60_000);
  expect(lit()).toBe(true);
  strip.away = false;
  await wait(20_000);
  expect(lit()).toBe(false);
});

it("also when a region was meant to change while it was away", async () => {
  led.upsertRegion({ ...region("b", 8000, 20_000), effect: { ...DEFAULT_WLED_EFFECT, fx: 1 } });
  await playing();
  leave();
  await wait(6000);
  led.pause();
  strip.away = false;
  await wait(20_000);
  expect(lit()).toBe(false);
});

it.each([
  [
    "whose color a person changed",
    {
      col: [
        [1, 2, 3],
        [0, 0, 0],
        [0, 0, 0]
      ]
    }
  ],
  ["that restarted with its own light", HA]
])("a plain strip %s meanwhile is left alone", async (_what, light) => {
  await playing();
  leave();
  await wait(1000);
  led.pause();
  await wait(60_000);
  Object.assign(strip.seg, light);
  strip.got = [];
  strip.away = false;
  await wait(60_000);
  expect(lit()).toBe(true);
  expect(strip.got).toEqual([]);
});

it("a plain strip also goes off when a brightness curve ran on for a while without it", async () => {
  const bri = [
    { t: 0, v: 40, bend: 0 },
    { t: 60_000, v: 255, bend: 0 }
  ];
  led.upsertRegion({ ...region("a", 0, 60_000), automation: { bri } } as Region);
  led.upsertDevice({ ...PLACE, name: "A", host: strip.host });
  await wait(2000);
  led.play(1000);
  await wait(3000);
  leave();
  await wait(50_000);
  led.pause();
  strip.away = false;
  await wait(20_000);
  expect(lit()).toBe(false);
});

it("a strip that did go off and was switched on by a person stays on after a WiFi drop", async () => {
  await playing();
  led.pause();
  await wait(1500);
  expect(lit()).toBe(false);
  strip.seg.on = true;
  strip.got = [];
  leave();
  await wait(10_000);
  strip.away = false;
  await wait(60_000);
  expect(strip.got).toEqual([]);
});

it("a strip that left the stage while changing its address goes off at the new one", async () => {
  await playing();
  leave();
  const first = led.listStages().activeId;
  led.createStage("Club");
  expect(led.listStages().activeId).not.toBe(first);
  await wait(10_000);
  strip.host = "10.0.0.7";
  strip.away = false;
  await wait(10_000);
  expect(lit()).toBe(true);
  found({ mac: "aabbcc", name: "x", host: "10.0.0.7", ver: "1", ledCount: 60 });
  await wait(10_000);
  expect(lit()).toBe(false);
});

it.each([
  ["held a moment ago goes off", 10_000, false],
  ["back with Home Assistant for long keeps its light", 60_000, true]
])("a festival strip leaving the stage, its paused frame %s", async (_what, ms, stays) => {
  await playing(true);
  led.pause();
  led.previewAt(2000);
  await wait(ms);
  strip.seg.on = true;
  led.createStage("Club");
  await wait(1000);
  expect(lit()).toBe(stays);
});

it("a festival strip away for 8 s at the stop goes off, before its own handback", async () => {
  await playing(true);
  strip.seg.on = true;
  leave();
  await wait(500);
  led.pause();
  await wait(8000);
  strip.away = false;
  await wait(8000);
  expect(lit()).toBe(false);
});

it.each([
  ["away for 40 s is Home Assistant's again", 40_000, false],
  ["that restarted is Home Assistant's", 10_000, true]
])("a festival strip %s: it is not taken back", async (_what, ms, restarted) => {
  await playing(true);
  leave();
  await wait(500);
  led.pause();
  await wait(ms);
  if (restarted) strip.bootAt = Date.now() - 2000;
  strip.got = [];
  strip.away = false;
  await wait(40_000);
  expect(strip.got.filter((m) => "fmute" in m)).toEqual([]);
});

it("a festival strip that missed a short play keeps Home Assistant's light", async () => {
  await playing(true);
  led.pause();
  await wait(60_000);
  leave();
  await wait(4000);
  led.play(1000);
  await wait(3000);
  led.pause();
  strip.got = [];
  await wait(5000);
  strip.away = false;
  await wait(20_000);
  expect(strip.got.filter((m) => "fmute" in m)).toEqual([]);
});

it("quitting while the strip is busy: no look is sent again after the off", async () => {
  await playing();
  strip.busy = true;
  led.seek(2000); // the region is sent, and dropped
  await wait(250);
  const done = led.shutdown();
  await wait(20);
  strip.busy = false;
  await wait(2000);
  await done;
  expect(lit()).toBe(false);
});

it("quitting while a look is on its way over HTTP: the off comes after it", async () => {
  await playing();
  sockets.at(-1)!.drop();
  strip.slowMs = 300;
  led.seek(2000);
  strip.slowMs = 5;
  const done = led.shutdown();
  await wait(2000);
  await done;
  expect(lit()).toBe(false);
});

it("a held frame let go at once is not frozen afterwards", async () => {
  await playing();
  led.pause();
  led.previewAt(2000);
  led.endPreview();
  await wait(1000);
  expect(strip.seg).toMatchObject({ on: false, frz: false });
});

it("a festival strip busy for longer than it stays the app's isn't taken back by an old command", async () => {
  await playing(true);
  led.pause();
  led.previewAt(2000);
  strip.busy = true;
  led.previewAt(3000);
  await wait(60_000);
  strip.busy = false;
  strip.got = [];
  await wait(10_000);
  expect(strip.got.filter((m) => m.seg)).toEqual([]);
});

it("a strip busy for five minutes is asked a few times a second, and left alone once removed", async () => {
  await playing();
  strip.busy = true;
  const send = vi.spyOn(sockets.at(-1)!, "send");
  led.seek(2000);
  await wait(300_000);
  expect(send.mock.calls.length).toBeLessThan(300 * 10);
  led.deleteDevice(device.id);
  send.mockClear();
  await wait(5000);
  expect(send).not.toHaveBeenCalled();
});

it("a plain strip goes off when its entry gets another strip's address by hand", async () => {
  await playing();
  led.upsertDevice({ ...device, host: "10.0.0.2", mac: null });
  await wait(5000);
  expect(lit()).toBe(false);
});

it("a strip's address may be pasted from the browser", () => {
  const host = (typed: string) =>
    WledDeviceInputSchema.safeParse({ ...PLACE, name: "A", host: typed }).data?.host;
  expect(host(" http://10.0.0.1/ ")).toBe("10.0.0.1");
  expect(host("https://wled-bar.local:8080/settings")).toBe("wled-bar.local:8080");
  expect(host("http://")).toBeUndefined();
});
