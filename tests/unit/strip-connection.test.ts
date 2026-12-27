import { Logger } from "@nestjs/common";
import { DJ_LAYER_SEGMENT_NAME } from "@backend/nest/features/led/led.constants";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import type { WledDevice } from "@backend/nest/features/led/led.types";
import { WledClient } from "@backend/nest/features/led/wled.client";
import { performance as clock } from "perf_hooks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

class FakeSocket {
  static readonly OPEN = 1;
  static last: FakeSocket;
  readyState = 0;
  sent: string[] = [];
  private listeners = new Map<string, (event: unknown) => void>();
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  addEventListener(type: string, fn: (event: unknown) => void) {
    this.listeners.set(type, fn);
  }
  emit(type: string, event: unknown = {}) {
    this.listeners.get(type)?.(event);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
}

const strip = { id: "a", host: "10.0.0.9", mac: null } as unknown as WledDevice;
let client: WledClient;
let seg: { id: number; start: number; stop: number }[];
let ver: string;

beforeEach(() => {
  vi.useFakeTimers();
  seg = [];
  ver = "1";
  vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", async (url: string) => {
    const json = async () => {
      if (url.endsWith("/si"))
        return { state: { seg }, info: { name: "x", ver, leds: { count: 1000, maxseg: 64 } } };
      if (url.endsWith("/state")) return { seg };
      if (url.includes("palx")) return { m: 0, p: {} };
      return url.endsWith("/cfg") ? {} : [];
    };
    return { ok: true, status: 200, json };
  });
  client = new WledClient();
});
afterEach(() => {
  client.onModuleDestroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = () => {
  client.connect(strip);
  FakeSocket.last.readyState = 1;
  FakeSocket.last.emit("open");
  return FakeSocket.last;
};

// WLED wled00/ws.cpp wsEvent: a text message over 1428 bytes arrives in parts and is
// answered {"error":9} without being applied.
it.each([16, 17, 20, 32])(
  "deck 2's overlays on a strip with %i segments fit WLED's WebSocket",
  async (n) => {
    seg = Array.from({ length: n }, (_, id) => ({ id, start: id * 30, stop: (id + 1) * 30 }));
    const overlays = new LayerSegments(client);
    const socket = open();
    overlays.ensure(strip, DJ_LAYER_SEGMENT_NAME);
    await vi.advanceTimersByTimeAsync(100);
    await overlays.idle(strip.host);
    expect(overlays.get(strip.host, DJ_LAYER_SEGMENT_NAME, 0)).toBe(n); // the app counts them as made
    const sizes = socket.sent.map((s) => s.length);
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(528); // ESP8266; an ESP32 takes 1428
  }
);

it("sets deck 2's overlays up soon after a strip that missed the first try is back", async () => {
  vi.spyOn(clock, "now").mockImplementation(() => Date.now());
  seg = [{ id: 0, start: 0, stop: 30 }];
  const overlays = new LayerSegments(client);
  open();
  await vi.advanceTimersByTimeAsync(100);
  const answering = globalThis.fetch;
  vi.stubGlobal("fetch", async () => {
    throw new Error("timeout");
  });
  overlays.ensure(strip, DJ_LAYER_SEGMENT_NAME);
  await vi.advanceTimersByTimeAsync(100);
  vi.stubGlobal("fetch", answering); // back; it reported its state before that request timed out
  for (let ms = 0; ms < 10_000; ms += 100) {
    overlays.ensure(strip, DJ_LAYER_SEGMENT_NAME); // asked for on every tick
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(overlays.get(strip.host, DJ_LAYER_SEGMENT_NAME, 0)).toBe(1);
});

// Reading the effect list (started by the same "open") keeps WLED's one JSON buffer busy.
it("still learns the state stream when WLED was busy for the first 3 s of the connection", () => {
  const socket = open();
  const busyUntil = performance.now() + 3000;
  let answered = 0;
  const answer = () => {
    const busy = performance.now() < busyUntil;
    socket.emit("message", {
      data: busy ? '{"error":3}' : JSON.stringify({ state: { fudp: 21324, seg: [] } })
    });
  };
  answer(); // the state WLED sends on connecting
  for (let ms = 0; ms < 60_000; ms += 50) {
    vi.advanceTimersByTime(50);
    for (; answered < socket.sent.length; answered++) answer();
  }
  expect(client.canStream(strip.host)).toBe(true);
});

// Up to 0.15 WLED draws segments one after the other: one switched off paints black over those under it.
it.each([
  ["0.15.5", false],
  ["0.13.3", false],
  ["16.0.1", true]
])("lays segments for layers over a strip with WLED %s: %s", async (version, layered) => {
  ver = version;
  seg = [{ id: 0, start: 0, stop: 30 }];
  const overlays = new LayerSegments(client);
  const socket = open();
  overlays.ensure(strip, "LEDroom layer 2");
  await vi.advanceTimersByTimeAsync(100);
  await overlays.idle(strip.host);
  expect(socket.sent.some((s) => s.includes("LEDroom layer 2"))).toBe(layered);
});
