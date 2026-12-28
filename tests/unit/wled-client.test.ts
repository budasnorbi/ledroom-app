import { Logger } from "@nestjs/common";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import type { WledDevice } from "@backend/nest/features/led/led.types";
import { WledClient } from "@backend/nest/features/led/wled.client";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A WebSocket that never connects by itself; tests open it and read what was sent. */
class FakeSocket {
  static readonly OPEN = 1;
  static sockets: FakeSocket[] = [];
  readyState = 0;
  binaryType = "";
  sent: string[] = [];
  closed = false;
  private listeners = new Map<string, ((event: unknown) => void)[]>();

  constructor(readonly url: string) {
    FakeSocket.sockets.push(this);
  }
  addEventListener(type: string, fn: (event: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  emit(type: string, event: unknown = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.emit("open");
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
}

const device = (host: string) => ({ id: host, host, mac: null }) as unknown as WledDevice;
const socketsOf = (host: string) => FakeSocket.sockets.filter((s) => s.url === `ws://${host}/ws`);

describe("WledClient", () => {
  let client: WledClient;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.sockets = [];
    fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("fetch", fetchMock);
    client = new WledClient();
  });

  afterEach(() => {
    client.onModuleDestroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Requests that set the strip's state over HTTP (opening the socket reads the effect list). */
  const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");

  it("sends state over the open WebSocket, cutting on the beat (tt 0) with the mute flag", () => {
    const d = device("10.0.0.1");
    client.connect(d);
    const [ws] = socketsOf("10.0.0.1");
    ws.open();

    client.applySegment(d, 2, { ...DEFAULT_WLED_EFFECT, fx: 7 });

    const sent = JSON.parse(ws.sent[ws.sent.length - 1]);
    // master power on too: a device switched off would show nothing
    expect(sent).toMatchObject({ on: true, tt: 0, v: false, fmute: false });
    expect(sent.seg[0]).toMatchObject({ id: 2, on: true, frz: false, fx: 7 });
    expect(posts()).toEqual([]);
  });

  it("keeps app-only effect fields out of what the device gets", () => {
    const d = device("10.0.0.1");
    client.connect(d);
    socketsOf("10.0.0.1")[0].open();
    client.applySegment(d, 0, {
      ...DEFAULT_WLED_EFFECT,
      period: 4,
      phase: 0.5,
      fxName: "Fest Strobe",
      dir: -1
    });
    const [seg] = JSON.parse(socketsOf("10.0.0.1")[0].sent.pop()!).seg;
    for (const field of ["period", "periodFit", "phase", "clock", "audio", "fxName", "dir"])
      expect(seg).not.toHaveProperty(field);
  });

  it("sends byte fields as whole numbers (WLED ignores fractional ones)", () => {
    const d = device("10.0.0.1");
    client.connect(d);
    const [ws] = socketsOf("10.0.0.1");
    ws.open();
    // a fade or brightness follow gives a fractional brightness
    client.applySegment(d, 0, { ...DEFAULT_WLED_EFFECT, bri: 127.6 });
    expect(JSON.parse(ws.sent.pop()!).seg[0].bri).toBe(128);
    client.updateSegment(d, 0, { bri: 63.2, sx: 300.4, ix: 7 });
    expect(JSON.parse(ws.sent.pop()!).seg[0]).toMatchObject({ bri: 63, sx: 255, ix: 7 });
  });

  it("measures a device's delay from its ping replies: half the median round trip plus a frame", () => {
    const priv = client as unknown as {
      pings: Map<number, { host: string; sentAt: number }>;
      readPingReply(msg: Buffer): void;
    };
    const reply = (token: number, fps: number) => {
      const msg = Buffer.alloc(14);
      msg.write("LRP1", 0);
      msg.writeUInt32LE(token, 4);
      msg.writeUInt16LE(fps, 8);
      return msg;
    };
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    expect(client.measuredDelayMs("10.0.0.9")).toBeNull();
    // round trips of 10, 30 and 12 ms: the median (12) counts, not the slow one
    [10, 30, 12].forEach((rtt, token) => {
      priv.pings.set(token, { host: "10.0.0.9", sentAt: now });
      now += rtt;
      priv.readPingReply(reply(token, 50));
    });
    expect(client.measuredDelayMs("10.0.0.9")).toBeCloseTo(12 / 2 + 1000 / 50);
    // an unknown token (late or foreign reply) changes nothing
    priv.readPingReply(reply(99, 10));
    expect(client.measuredDelayMs("10.0.0.9")).toBeCloseTo(26);
    // forgetting the device forgets its delay
    client.forget("10.0.0.9");
    expect(client.measuredDelayMs("10.0.0.9")).toBeNull();
  });

  it("anchors a cycle that began before device time 0 without losing its phase", () => {
    const d = device("10.0.0.1");
    client.connect(d);
    const [ws] = socketsOf("10.0.0.1");
    ws.open();
    const effect = { ...DEFAULT_WLED_EFFECT, clock: true, period: 4 };

    // song time 100 ms, a quarter into a 2 s cycle: the cycle began at -400 ms
    client.applySegment(d, 0, effect, {
      clock: { periodMs: 2000, startMs: -400 },
      timebaseMs: 100
    });
    const early = JSON.parse(ws.sent[ws.sent.length - 1]);
    // as the device's unsigned 32 bit clock has it: its (now - start) is 500 ms again
    expect(early.fc.t).toBe(2 ** 32 - 400);
    expect((early.tb - early.fc.t) | 0).toBe(500);

    // later in the song nothing changes
    client.applySegment(d, 0, effect, {
      clock: { periodMs: 2000, startMs: 61_234.4 },
      timebaseMs: 62_000
    });
    expect(JSON.parse(ws.sent[ws.sent.length - 1]).fc).toMatchObject({
      seg: 0,
      p: 2000,
      t: 61_234
    });
  });

  it("falls back to an HTTP POST while the socket is down", () => {
    const d = device("10.0.0.2");
    client.segmentOff(d, 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://10.0.0.2/json/state");
    expect(JSON.parse(init.body).seg).toEqual([{ id: 1, on: false, frz: false }]);
  });

  it("sends the recent commands again when WLED drops one (busy JSON buffer)", () => {
    const d = device("10.0.0.3");
    client.connect(d);
    const socket = socketsOf("10.0.0.3")[0];
    socket.open();
    client.segmentOff(d, 0);
    client.segmentOff(d, 1);
    const sent = socket.sent.length;
    socket.emit("message", { data: '{"error":3}' });
    socket.emit("message", { data: '{"error":3}' }); // one resend for a burst of drops
    vi.advanceTimersByTime(50);
    const resent = socket.sent.slice(sent).map((s) => JSON.parse(s).seg);
    expect(resent).toEqual([
      [{ id: 0, on: false, frz: false }],
      [{ id: 1, on: false, frz: false }]
    ]);

    // less and less often, so a stuck device isn't flooded
    for (let i = 0; i < 10; i++) {
      socket.emit("message", { data: '{"error":3}' });
      vi.advanceTimersByTime(50);
    }
    expect(socket.sent.length).toBeLessThan(sent + 2 * 6);
  });

  it("a strip busy for a second still gets the newest look, at the song's time by then", () => {
    const d = device("10.0.0.3");
    client.connect(d);
    const [socket] = socketsOf("10.0.0.3");
    socket.open();
    const busyUntil = performance.now() + 1000;
    const took: { seg: { bri: number }[]; tb: number; at: number }[] = [];
    const start = performance.now();
    let answered = 0;
    const answer = () => {
      for (; answered < socket.sent.length; answered++) {
        if (socket.sent[answered] === "ping") continue;
        if (performance.now() < busyUntil) socket.emit("message", { data: '{"error":3}' });
        else took.push({ ...JSON.parse(socket.sent[answered]), at: performance.now() - start });
      }
    };
    client.applySegment(d, 0, { ...DEFAULT_WLED_EFFECT, bri: 50 }, { timebaseMs: 4000 });
    client.applySegment(d, 0, { ...DEFAULT_WLED_EFFECT, bri: 200 }, { timebaseMs: 5000 });
    for (let ms = 0; ms < 2000; ms += 10) {
      answer();
      vi.advanceTimersByTime(10);
    }
    expect(took.map((t) => t.seg[0].bri)).toEqual([200]); // the look before it is not shown again
    expect(Math.abs(took[0].tb - 5000 - took[0].at)).toBeLessThan(20);
    expect(socket.sent.length).toBeLessThan(15);
  });

  it("sends commands over HTTP one after the other, again when the strip was busy (503)", async () => {
    const d = device("10.0.0.2");
    const took: number[] = [];
    let busy = 2;
    let under = 0;
    fetchMock.mockImplementation(async (_url: string, init?: { body: string }) => {
      expect(++under).toBe(1);
      const bri = JSON.parse(init!.body).seg[0].bri;
      // the first one is slow: those after it must not overtake it
      await new Promise((resolve) => setTimeout(resolve, took.length ? 10 : 200));
      under--;
      if (busy-- > 0) return { ok: false, status: 503 };
      took.push(bri);
      return { ok: true, status: 200 };
    });
    client.updateSegment(d, 0, { bri: 10 });
    client.updateSegment(d, 1, { bri: 20 });
    await vi.advanceTimersByTimeAsync(50);
    client.updateSegment(d, 0, { bri: 30 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(took.at(-1)).toBe(30);
    expect(took).toContain(20);
    expect(took.lastIndexOf(10)).toBeLessThan(took.indexOf(30));
  });

  it("what waits for HTTP goes out first once the socket opens", async () => {
    const d = device("10.0.0.2");
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    client.updateSegment(d, 0, { bri: 10 });
    client.updateSegment(d, 1, { bri: 20 });
    const [socket] = socketsOf("10.0.0.2");
    socket.open();
    client.updateSegment(d, 1, { bri: 30 });
    const sent = socket.sent.map((s) => JSON.parse(s).seg?.[0]).filter(Boolean);
    expect(sent.map((s) => s.bri)).toEqual([10, 20, 30]);
    expect(posts()).toHaveLength(1);
  });

  it("reads the effect list of a WLED before 0.14, which has no effect metadata (501)", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/fxdata")) return { ok: false, status: 501 };
      const json = async () => {
        if (url.endsWith("/eff")) return ["Solid", "Blink"];
        if (url.endsWith("/si"))
          return { state: { seg: [] }, info: { name: "x", ver: "0.13.3", leds: { count: 30 } } };
        return url.includes("palx") ? { m: 0, p: {} } : [];
      };
      return { ok: true, status: 200, json };
    });
    const catalog = await client.getCatalog(device("10.0.0.2"));
    expect(catalog).toMatchObject({ effects: ["Solid", "Blink"], fxdata: ["", ""], ledCount: 30 });
  });

  it("finds the saved effect list of a strip that learnt its MAC from it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wled-catalogs-"));
    vi.spyOn(client as never, "catalogDir").mockReturnValue(dir as never);
    fetchMock.mockImplementation(async (url: string) => {
      const json = async () => {
        if (url.endsWith("/eff")) return ["Solid", "Blink"];
        if (url.endsWith("/si"))
          return {
            state: { seg: [] },
            info: { name: "x", ver: "16.0.1", mac: "aabbcc", leds: { count: 30 } }
          };
        return url.includes("palx") ? { m: 0, p: {} } : [];
      };
      return { ok: true, status: 200, json };
    });
    const d = device("10.0.0.2");
    await client.getCatalog(d);
    client.forget(d.host);
    fetchMock.mockRejectedValue(new Error("timeout")); // the strip is off now
    const catalog = await client.getCatalog({ ...d, mac: "aabbcc" });
    expect(catalog).toMatchObject({ offline: true, effects: ["Solid", "Blink"] });
    rmSync(dir, { recursive: true });
  });

  it("asks for the state when WLED was too busy to send it on connecting", () => {
    client.connect(device("10.0.0.3"));
    const socket = socketsOf("10.0.0.3")[0];
    socket.open();
    socket.emit("message", { data: '{"error":3}' });
    vi.advanceTimersByTime(400);
    expect(socket.sent.map((s) => JSON.parse(s))).toEqual([{ v: true }]);
  });

  it("warns once while a device is offline, and again only after it came back", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    fetchMock.mockRejectedValue(new Error("timeout"));
    const d = device("10.0.0.2");
    for (let i = 0; i < 3; i++) client.segmentOff(d, i);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await Promise.resolve();
    expect(warn).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    client.segmentOff(d, 1);
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith("WLED 10.0.0.2: reachable again"));
    fetchMock.mockRejectedValue(new Error("timeout"));
    client.segmentOff(d, 1);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
  });

  it("asks again when WLED answers a catalog request as busy (503)", async () => {
    let busy = 2;
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/json/si") && busy-- > 0
        ? { ok: false, status: 503, json: async () => ({}) }
        : {
            ok: true,
            status: 200,
            json: async () =>
              url.endsWith("/json/si")
                ? { state: { seg: [] }, info: { name: "Room", ver: "x", leds: { count: 900 } } }
                : url.includes("palx")
                  ? { m: 0, p: {} }
                  : []
          }
    );
    const catalog = client.getCatalog(device("10.0.0.9"), true);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(catalog).resolves.toMatchObject({ name: "Room", ledCount: 900 });
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/json/si"))).toHaveLength(3);
  });

  it("switches off again when WLED was too busy to take it (stage switched, app closed)", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503 });
    const off = client.segmentsOffNow("10.0.0.9", [0]);
    await vi.advanceTimersByTimeAsync(1000);
    await off;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("asks again when WLED cuts a large catalog answer short (truncated JSON)", async () => {
    let cut = 1;
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => {
        if (url.endsWith("/json/fxdata") && cut-- > 0) return JSON.parse('["a","b');
        return url.endsWith("/json/si")
          ? { state: { seg: [] }, info: { name: "Room", ver: "x", leds: { count: 900 } } }
          : url.includes("palx")
            ? { m: 0, p: {} }
            : ["x"];
      }
    }));
    const catalog = client.getCatalog(device("10.0.0.9"), true);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(catalog).resolves.toMatchObject({ fxdata: ["x"] });
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/json/fxdata"))).toHaveLength(
      2
    );
  });

  it("any refresh that finds a new effect list tells the listeners (regions follow names)", async () => {
    let effects = ["Solid", "Fest Clouds Fade Mix"];
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.endsWith("/json/si")
          ? { state: { seg: [] }, info: { name: "Room", ver: "x", leds: { count: 900 } } }
          : url.endsWith("/json/eff")
            ? effects
            : url.includes("palx")
              ? { m: 0, p: {} }
              : []
    }));
    const told: string[][] = [];
    client.onCatalogChanged((_host, catalog) => told.push(catalog.effects));
    const d = device("10.0.0.9");
    await client.getCatalog(d, true);
    await client.getCatalog(d, true);
    expect(told).toEqual([]); // first load and same list: nothing to tell

    // new firmware: an effect slots in before the clouds (not via the reconnect recheck)
    effects = ["Solid", "Fest New", "Fest Clouds Fade Mix"];
    await client.getCatalog(d, true);
    expect(told).toEqual([effects]);
  });

  it("tells about an edited custom palette, not about palettes it could not read", async () => {
    let palx: object | null = { "255": [[0, 255, 0, 0]] };
    fetchMock.mockImplementation(async (url: string) => ({
      ok: !!palx || !url.includes("palx"),
      status: palx || !url.includes("palx") ? 200 : 500,
      json: async () =>
        url.endsWith("/json/si")
          ? { state: { seg: [] }, info: { name: "Room", ver: "x", leds: { count: 900 } } }
          : url.includes("palx")
            ? { m: 0, p: structuredClone(palx) }
            : []
    }));
    const told: unknown[] = [];
    client.onCatalogChanged((_host, catalog) => told.push(catalog.paletteDefs));
    const d = device("10.0.0.9");
    await client.getCatalog(d, true);
    await client.getCatalog(d, true);
    palx = null;
    expect((await client.getCatalog(d, true)).paletteDefs).toEqual({ "255": [[0, 255, 0, 0]] });
    expect(told).toEqual([]);
    palx = { "255": [[0, 0, 0, 255]] };
    await client.getCatalog(d, true);
    expect(told).toEqual([palx]);
  });

  it("freezes a held effect without a cycle clock shortly after it started", () => {
    const d = device("10.0.0.3");
    client.connect(d);
    const [ws] = socketsOf("10.0.0.3");
    ws.open();
    client.applySegment(d, 0, DEFAULT_WLED_EFFECT, { hold: true });
    const before = ws.sent.length;

    vi.advanceTimersByTime(500);

    expect(ws.sent.length).toBe(before + 1);
    expect(JSON.parse(ws.sent[before]).seg).toEqual([{ id: 0, frz: true }]);
  });

  it("a newer apply cancels the pending freeze of the one before", () => {
    const d = device("10.0.0.3");
    client.connect(d);
    const [ws] = socketsOf("10.0.0.3");
    ws.open();
    client.applySegment(d, 0, DEFAULT_WLED_EFFECT, { hold: true });
    client.applySegment(d, 0, DEFAULT_WLED_EFFECT);
    const before = ws.sent.length;
    vi.advanceTimersByTime(500);
    expect(ws.sent.length).toBe(before);
  });

  it("a forgotten device is left alone: its pending freeze does not reconnect to it", () => {
    const d = device("10.0.0.4");
    client.connect(d);
    socketsOf("10.0.0.4")[0].open();
    client.applySegment(d, 0, DEFAULT_WLED_EFFECT, { hold: true });

    client.forget("10.0.0.4");
    expect(socketsOf("10.0.0.4")[0].closed).toBe(true);
    vi.advanceTimersByTime(60_000);

    // no second socket, no HTTP fallback to the deleted device
    expect(socketsOf("10.0.0.4")).toHaveLength(1);
    expect(posts()).toEqual([]);
  });

  it("forgetting one host keeps another host's pending freeze", () => {
    const a = device("10.0.0.5");
    const b = device("10.0.0.6");
    client.connect(a);
    client.connect(b);
    socketsOf("10.0.0.5")[0].open();
    socketsOf("10.0.0.6")[0].open();
    client.applySegment(b, 3, DEFAULT_WLED_EFFECT, { hold: true });

    client.forget("10.0.0.5");
    vi.advanceTimersByTime(500);

    const sent = socketsOf("10.0.0.6")[0].sent;
    expect(JSON.parse(sent[sent.length - 1]).seg).toEqual([{ id: 3, frz: true }]);
  });

  it("reconnects with backoff after the socket closes, but not after forget", () => {
    client.connect(device("10.0.0.7"));
    socketsOf("10.0.0.7")[0].emit("close");
    vi.advanceTimersByTime(600);
    expect(socketsOf("10.0.0.7")).toHaveLength(2);

    client.forget("10.0.0.7");
    socketsOf("10.0.0.7")[1].emit("close");
    vi.advanceTimersByTime(60_000);
    expect(socketsOf("10.0.0.7")).toHaveLength(2);
  });

  it("keeps the effect list when overlay segments are made, with the new segments in it", async () => {
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.endsWith("/json/si")
          ? {
              state: { seg: [{ id: 0, start: 0, stop: 60 }] },
              info: { name: "Room", ver: "x", leds: { count: 60 } }
            }
          : url.endsWith("/json/eff")
            ? ["Solid"]
            : url.includes("palx")
              ? { m: 0, p: {} }
              : []
    }));
    const d = device("10.0.0.9");
    client.connect(d);
    await client.getCatalog(d);
    client.setLayerSegments(d, [{ id: 1, start: 0, stop: 60, name: "over", blendMode: 10 }]);
    expect(client.cachedCatalog(d.host)).toMatchObject({
      effects: ["Solid"],
      segments: [{ id: 0 }, { id: 1, name: "over" }]
    });

    // the segments alone are one request, not the whole effect list
    fetchMock.mockClear();
    fetchMock.mockImplementationOnce(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ seg: [{ id: 0, start: 0, stop: 60 }] })
    }));
    expect(await client.getCatalog(d, "segments")).toMatchObject({
      effects: ["Solid"],
      segments: [{ id: 0, start: 0, stop: 60 }]
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["http://10.0.0.9/json/state"]);

    // back after a drop: who waits for its segments is told once it answers HTTP
    const seen = vi.fn();
    client.onSegments(seen);
    socketsOf(d.host)[0].open();
    await vi.waitFor(() => expect(seen).toHaveBeenCalledWith(d.host, [{ id: 0, name: "" }], true));

    // cut in two in WLED's own page: the list follows, and who asked is told
    const changed = vi.fn();
    client.onOwnSegmentsChanged(changed);
    const report = (seg: object[]) =>
      socketsOf(d.host)[0].emit("message", { data: JSON.stringify({ state: { seg } }) });
    socketsOf(d.host)[0].open();
    const over = { id: 1, start: 0, stop: 60, n: "LEDroom layer 2" };
    report([{ id: 0, start: 0, stop: 60 }, over]);
    changed.mockClear();
    report([{ id: 0, start: 0, stop: 30 }, over, { id: 2, start: 30, stop: 60 }]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(client.cachedCatalog(d.host)?.segments.map((s) => s.stop)).toEqual([30, 60, 60]);
  });

  it("reads the effect list of a strip that was dropped and is used again (stage switch)", async () => {
    const d = device("10.0.0.31");
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.endsWith("/json/si")
          ? { state: { seg: [] }, info: { name: "Room", ver: "x", leds: { count: 60 } } }
          : url.endsWith("/json/eff")
            ? ["Solid"]
            : url.includes("palx")
              ? { m: 0, p: {} }
              : []
    }));
    for (const round of [0, 1]) {
      client.connect(d);
      socketsOf(d.host)[round].open();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.cachedCatalog(d.host)?.effects).toEqual(["Solid"]);
      client.forget(d.host);
    }
  });

  it("tells the listeners about a strip that was off when its effect list was asked for", async () => {
    const d = device("10.0.0.9");
    client.connect(d);
    fetchMock.mockRejectedValue(new Error("off"));
    await expect(client.getCatalog(d)).rejects.toThrow("off");
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.endsWith("/json/si")
          ? { state: { seg: [] }, info: { name: "Room", ver: "x", leds: { count: 60 } } }
          : url.endsWith("/json/eff")
            ? ["Solid"]
            : url.includes("palx")
              ? { m: 0, p: {} }
              : []
    }));
    const told = vi.fn();
    client.onCatalogChanged(told);
    socketsOf(d.host)[0].open();
    await vi.advanceTimersByTimeAsync(0);
    expect(told).toHaveBeenCalledTimes(1);
    expect(client.cachedCatalog(d.host)?.effects).toEqual(["Solid"]);
  });

  it("opens the socket again and shows the strip as gone once its probes stay unanswered", () => {
    const d = device("10.0.0.8");
    client.connect(d);
    socketsOf(d.host)[0].open();
    socketsOf(d.host)[0].emit("message", {
      data: JSON.stringify({ state: { fudp: 21324, seg: [] } })
    });
    const priv = client as unknown as {
      pingAll(): void;
      pings: Map<number, unknown>;
      getUdp(): unknown;
      readPingReply(msg: Buffer): void;
    };
    priv.getUdp = () => ({ send: () => undefined });
    priv.pingAll();
    const reply = Buffer.alloc(14);
    reply.write("LRP1", 0);
    reply.writeUInt32LE([...priv.pings.keys()][0], 4);
    priv.readPingReply(reply);
    for (let i = 0; i < 3; i++) priv.pingAll();
    expect(socketsOf(d.host)).toHaveLength(1);
    expect(client.status(d.host).streaming).toBe(true);
    for (let i = 0; i < 4; i++) priv.pingAll();
    expect(socketsOf(d.host)).toHaveLength(2);
    // the dead socket's late close doesn't open a third one
    socketsOf(d.host)[0].emit("close");
    vi.advanceTimersByTime(900);
    expect(socketsOf(d.host)).toHaveLength(2);
    expect(client.status(d.host)).toMatchObject({
      connected: false,
      streaming: false,
      delayMs: null
    });
  });

  it("tries the socket when a strip answers again after a gap (it may have restarted)", () => {
    const d = device("10.0.0.32");
    client.connect(d);
    const socket = socketsOf(d.host)[0];
    socket.open();
    socket.emit("message", { data: JSON.stringify({ state: { fudp: 21324, seg: [] } }) });
    const priv = client as unknown as {
      pingAll(): void;
      pings: Map<number, unknown>;
      getUdp(): unknown;
      readPingReply(msg: Buffer): void;
    };
    priv.getUdp = () => ({ send: () => undefined });
    const send = vi.spyOn(socket, "send");
    const answer = () => {
      const reply = Buffer.alloc(14);
      reply.write("LRP1", 0);
      reply.writeUInt32LE([...priv.pings.keys()].at(-1)!, 4);
      priv.readPingReply(reply);
    };
    priv.pingAll();
    answer();
    expect(send).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) priv.pingAll();
    answer();
    expect(send).toHaveBeenCalledWith(JSON.stringify({ lv: false }));
  });

  /** A connected strip taking the stream; `on`: its state says it is switched on. */
  const streaming = (host: string, on = true) => {
    const d = device(host);
    client.connect(d);
    const socket = socketsOf(host)[0];
    socket.open();
    socket.emit("message", { data: JSON.stringify({ state: { on, fudp: 21324, seg: [] } }) });
    (client as unknown as { getUdp(): unknown }).getUdp = () => ({ send: () => undefined });
    socket.sent = [];
    const stream = () => client.streamSegments(host, [{ segId: 0, effect: DEFAULT_WLED_EFFECT }]);
    return {
      d,
      stream,
      sent: () => socket.sent.filter((m) => m !== "ping").map((m) => JSON.parse(m))
    };
  };

  it("switches off again after a pause: the packet sent just before can arrive after it", () => {
    const { d, stream, sent } = streaming("10.0.0.40");
    stream();
    client.segmentOff(d, 0);
    vi.advanceTimersByTime(1000);
    const off = { id: 0, on: false, frz: false };
    // out of the stream before it, which puts back the blend a darkening layer had
    expect(sent().map((m) => m.seg)).toEqual([[off], [{ id: 0 }], [off]]);
  });

  it("doesn't repeat a command once the stream goes on", () => {
    const { d, stream, sent } = streaming("10.0.0.41");
    stream();
    client.segmentOff(d, 0);
    vi.advanceTimersByTime(50);
    stream();
    vi.advanceTimersByTime(1000);
    expect(sent()).toHaveLength(1);
  });

  it("switches a strip on that Home Assistant switched off before the stream reaches it", () => {
    const { stream, sent } = streaming("10.0.0.42", false);
    stream();
    stream();
    expect(sent()).toEqual([{ on: true, tt: 0, v: false, fmute: false }]);
    client.streamTime("10.0.0.42", []);
    expect(sent()).toHaveLength(1);
  });

  it("switches a strip on for an uploaded show too", () => {
    const { sent } = streaming("10.0.0.43", false);
    const deck = { deck: 0, hash: 1, playing: true, level: 1, songMs: 0, rate: 1 };
    client.streamTime("10.0.0.43", [deck]);
    expect(sent()).toMatchObject([{ on: true }]);
  });

  it("leaves a strip switched off while its deck plays with the fader down", () => {
    const { sent } = streaming("10.0.0.45", false);
    const deck = { deck: 0, hash: 1, playing: false, level: 0, songMs: 0, rate: 1 };
    client.streamTime("10.0.0.45", [deck]);
    expect(sent()).toEqual([]);
    client.streamTime("10.0.0.45", [{ ...deck, playing: true, level: 1 }]);
    expect(sent()).toMatchObject([{ on: true }]);
  });

  it("leaves a strip switched off when the packets only end the show", () => {
    const { sent } = streaming("10.0.0.44", false);
    client.streamTime("10.0.0.44", []);
    client.streamSegments("10.0.0.44", [{ segId: 0 }]);
    expect(sent()).toEqual([]);
  });

  it("splits the state of many segments into packets the ESP32 can read", () => {
    const d = device("10.0.0.8");
    client.connect(d);
    socketsOf(d.host)[0].open();
    const state = { fudp: 21324, faud: 1, fahead: 1, fwin: 1, seg: [] };
    socketsOf(d.host)[0].emit("message", { data: JSON.stringify({ state }) });
    const sent: Buffer[] = [];
    (client as unknown as { getUdp(): unknown }).getUdp = () => ({
      send: (packet: Buffer) => sent.push(packet)
    });
    const effect = DEFAULT_WLED_EFFECT;
    client.streamSegments(
      d.host,
      Array.from({ length: 40 }, (_, segId) => ({
        segId,
        effect,
        next: { inMs: 100, state: { segId, effect } }
      }))
    );
    expect(sent).toHaveLength(3);
    expect(Math.max(...sent.map((b) => b.length))).toBeLessThanOrEqual(1460);
  });

  it("tries again when the socket opens during a first read that then fails", async () => {
    let fail: (e: Error) => void = () => undefined;
    fetchMock.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.endsWith("/json/si")
          ? { state: { seg: [] }, info: { name: "Room", ver: "x", leds: { count: 60 } } }
          : url.includes("palx")
            ? { m: 0, p: {} }
            : []
    }));
    const d = device("10.0.0.9");
    client.connect(d);
    const first = client.getCatalog(d);
    first.catch(() => undefined);
    socketsOf(d.host)[0].open();
    fail(new Error("timeout"));
    await expect(first).rejects.toThrow("timeout");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(client.cachedCatalog(d.host)?.ledCount).toBe(60);
  });

  it("reads a strip's effect list once for all who ask at the same time", async () => {
    let answer: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => (answer = resolve));
    fetchMock.mockImplementation(async (url: string) => {
      await slow;
      const json = url.endsWith("/json/si")
        ? { state: { seg: [] }, info: { name: "Room", ver: "x", leds: { count: 60 } } }
        : url.includes("palx")
          ? { m: 0, p: {} }
          : [];
      return { ok: true, status: 200, json: async () => json };
    });
    const told = vi.fn();
    client.onCatalogChanged(told);
    const d = device("10.0.0.9");
    const reads = [client.getCatalog(d), client.getCatalog(d, true)];
    answer();
    await Promise.all(reads);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/json/eff"))).toHaveLength(1);
    expect(told).not.toHaveBeenCalled();
  });

  it("always gives the brightness, and leaves a segment at 0 off (WLED ignores a 0 with on)", () => {
    const d = device("10.0.0.1");
    client.connect(d);
    const [ws] = socketsOf(d.host);
    ws.open();
    client.applySegment(d, 0, DEFAULT_WLED_EFFECT);
    client.applySegment(d, 0, { ...DEFAULT_WLED_EFFECT, bri: 0 });
    const segs = ws.sent.map((s) => JSON.parse(s).seg[0]);
    expect(segs).toMatchObject([
      { on: true, bri: 255 },
      { on: false, bri: 0 }
    ]);
  });

  it("learns the UDP stream port from the device's state", () => {
    client.connect(device("10.0.0.8"));
    const [ws] = socketsOf("10.0.0.8");
    ws.open();
    expect(client.canStream("10.0.0.8")).toBe(false);
    ws.emit("message", { data: JSON.stringify({ state: { fudp: 21324, seg: [] } }) });
    expect(client.canStream("10.0.0.8")).toBe(true);
    // an ack without a state changes nothing; a state without the port takes it away
    ws.emit("message", { data: JSON.stringify({ success: true }) });
    expect(client.canStream("10.0.0.8")).toBe(true);
    ws.emit("message", { data: JSON.stringify({ state: { seg: [] } }) });
    expect(client.canStream("10.0.0.8")).toBe(false);
  });
});
