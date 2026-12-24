import { DJ_LAYER_SEGMENT_NAME } from "@backend/nest/features/led/led.constants";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import type { WledDevice } from "@backend/nest/features/led/led.types";
import { WledClient } from "@backend/nest/features/led/wled.client";
import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The strip's end: it answers each command with its state while the connection is known to it. */
class FakeSocket {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  private listeners = new Map<string, (event: unknown) => void>();
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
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
const own = { id: 0, start: 0, stop: 30, n: "" };
let client: WledClient;
let now: number;

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", async (url: string) => ({
    ok: true,
    status: 200,
    json: async () => {
      if (url.endsWith("/si"))
        return {
          state: { seg: [own] },
          info: { name: "x", ver: "1", leds: { count: 30, maxseg: 32 } }
        };
      if (url.endsWith("/state")) return { seg: [own] };
      if (url.includes("palx")) return { m: 0, p: {} };
      return url.endsWith("/cfg") ? {} : [];
    }
  }));
  client = new WledClient();
});
afterEach(() => {
  client.onModuleDestroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Laptop asleep for 10 minutes: no timer runs, so no probe goes unanswered, but the strip gave
// itself back to Home Assistant after 30 s (its overlay segments deleted) and dropped the
// connection. The laptop's socket stays "open" until something is sent over it.
it("checks a strip's socket after the laptop slept, though no probe went unanswered", async () => {
  const priv = client as unknown as {
    pingAll(): void;
    pings: Map<number, unknown>;
    getUdp(): unknown;
    readPingReply(msg: Buffer): void;
  };
  priv.getUdp = () => ({ send: () => undefined });
  const answeredPing = () => {
    now += 1000;
    priv.pingAll();
    const reply = Buffer.alloc(14);
    reply.write("LRP1", 0);
    reply.writeUInt32LE([...priv.pings.keys()].at(-1)!, 4);
    priv.readPingReply(reply);
  };
  const overlays = new LayerSegments(client);
  client.connect(strip);
  const socket = FakeSocket.all[0];
  socket.readyState = 1;
  socket.emit("open");
  await vi.advanceTimersByTimeAsync(100);
  socket.emit("message", { data: JSON.stringify({ state: { fudp: 21330, seg: [own] } }) });
  overlays.ensure(strip, DJ_LAYER_SEGMENT_NAME);
  await overlays.idle(strip.host);
  expect(overlays.get(strip.host, DJ_LAYER_SEGMENT_NAME, 0)).toBe(1);
  for (let i = 0; i < 5; i++) answeredPing();

  const before = socket.sent.length;
  now += 10 * 60_000; // asleep
  for (let i = 0; i < 60; i++) answeredPing(); // a minute awake again, the strip answers

  // the app still counts deck 2's segment as there, so it has to have touched the dead socket
  // (the strip resets it, it reopens, the state shows the overlay gone) or opened a new one
  expect(overlays.get(strip.host, DJ_LAYER_SEGMENT_NAME, 0)).toBe(1);
  expect(socket.sent.length > before || FakeSocket.all.length > 1).toBe(true);
});
