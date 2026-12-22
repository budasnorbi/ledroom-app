/**
 * Every Fest effect, drawn by the strip's firmware (C++, festival_fx) and by the
 * app's port (renderFest, the stage editor's renderer), must give the same pixels.
 *
 * The test takes over the first strip that answers (stop the show first): for
 * each effect it streams a state packet like the app does (encodeStatePacket),
 * holding the cycle clock at fixed positions, reads the strip's live view and
 * compares it LED by LED with renderFest at the same position. No fitting: a
 * held clock is exact on both sides.
 * LEDROOM_STRIP=<host> picks the strip; LEDROOM_EFFECT=<part of a name> only some effects.
 */
import { effectWithDefaults, DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { isAppSegment } from "@backend/nest/features/led/led.constants";
import type { WledCatalog, WledDevice, WledEffect } from "@backend/nest/features/led/led.types";
import { WledClient } from "@backend/nest/features/led/wled.client";
import { encodeStatePacket, StreamSegment } from "@backend/nest/features/led/wled.stream";
import { canRenderInApp, paletteLut, renderFest } from "@render/utils/fest-render";
import dgram from "node:dgram";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const DB_PATH =
  process.env.LEDROOM_DB ?? path.join(process.env.APPDATA ?? "", "LEDroom", "ledroom-timeline.db");
/** Clock positions each effect is held at: early, mid and late in a cycle, low and high cycle counts (noise, sparks, jumps). */
const POSITIONS = [0.1, 0.37, 0.62, 0.93, 1.25, 37.5, 200.81];
/** Colors 1-3 (a lit background, so effects that draw over it show it). */
const COLORS: WledEffect["col"] = [
  [255, 80, 0],
  [0, 0, 40],
  [0, 120, 255]
];
/** Most difference of one channel (0-255): the strip rounds its 16 bit colors to 8 bit for the live view. */
const MAX_CHANNEL_DIFF = 3;
/** Wait after a packet before a live frame counts (a few frames at the strip's rate). */
const SETTLE_MS = 120;
/** Sends (and live frames) per position before a difference counts. */
const SEND_ATTEMPTS = 3;

const client = new WledClient();
let target: { device: WledDevice; catalog: WledCatalog; port: number } | null = null;
let udp: dgram.Socket;
let seq = 0;

beforeAll(async () => {
  const hosts = process.env.LEDROOM_STRIP
    ? [{ id: "strip", name: process.env.LEDROOM_STRIP, host: process.env.LEDROOM_STRIP, mac: null }]
    : fs.existsSync(DB_PATH)
      ? (() => {
          const db = new DatabaseSync(DB_PATH, { readOnly: true });
          const rows = db.prepare("SELECT id, name, host, mac FROM devices").all();
          db.close();
          return rows as unknown as WledDevice[];
        })()
      : [];
  for (const device of hosts as WledDevice[]) {
    const catalog = await client.getCatalog(device, true).catch(() => null);
    if (!catalog || catalog.offline) continue;
    const state = (await (await fetch(`http://${device.host}/json/state`)).json()) as { fudp?: number };
    if (typeof state.fudp !== "number") continue; // no festival_fx stream
    target = { device, catalog, port: state.fudp };
    break;
  }
  udp = dgram.createSocket("udp4");
  // above any sequence number the app sent lately (the strip drops older ones for a second)
  seq = Math.floor(Date.now() / 1000);
});
afterAll(() => {
  client.onModuleDestroy();
  udp?.close();
});

describe("every Fest effect: strip firmware = app renderer", () => {
  // about 230 effects x 7 positions, each waiting for a live frame: minutes
  it("draws the same pixels at the same clock position", { timeout: 15 * 60_000 }, async () => {
    expect(target, "no strip with festival_fx answers").not.toBeNull();
    const { device, catalog, port } = target!;
    const own = catalog.segments.filter((s) => !isAppSegment(s.name));
    // the longest segment shows the effect, the others are switched off
    const seg = [...own].sort((a, b) => b.stop - b.start - (a.stop - a.start))[0];
    const len = seg.stop - seg.start;
    const live = liveFrames(device.host);
    const filter = process.env.LEDROOM_EFFECT?.toLowerCase();
    const failures: string[] = [];
    const skipped: string[] = [];
    let checked = 0;
    try {
      for (const [fx, name] of catalog.effects.entries()) {
        if (!name.startsWith("Fest ") || (filter && !name.toLowerCase().includes(filter))) continue;
        if (!canRenderInApp(name)) {
          skipped.push(name);
          continue;
        }
        const effect: WledEffect = {
          ...effectWithDefaults(catalog.fxdata[fx], fx, { ...DEFAULT_WLED_EFFECT, col: COLORS }),
          bri: 255
        };
        const palette = paletteLut(effect.pal, catalog.paletteDefs[String(effect.pal)], effect.col);
        let worst = { diff: -1, at: 0, led: 0, strip: [0, 0, 0], app: [0, 0, 0] };
        for (const position of POSITIONS) {
          const segments: StreamSegment[] = catalog.segments.map((s) =>
            s.id === seg.id
              ? { segId: s.id, effect, clock: { periodMs: 1000, position }, hold: true }
              : { segId: s.id }
          );
          // the position as the packet carries it (Q16.16): an edge (a strobe's end) right at
          // `position` must fall on the same side for both
          const sent = Math.round(position * 65536) / 65536;
          const cycle = Math.floor(sent);
          const app = renderFest({ name, effect, len, cycle, frac: sent - cycle, palette, newCycle: false })!;
          // UDP may drop a packet and a live frame may be one behind: a difference has to
          // hold over a few sends to count
          let here = worst;
          for (let attempt = 0; attempt < SEND_ATTEMPTS; attempt++) {
            const packet = encodeStatePacket(++seq, false, segments);
            await new Promise<void>((res, rej) =>
              udp.send(packet, port, device.host, (err) => (err ? rej(err) : res()))
            );
            const strip = (await live.after(Date.now() + SETTLE_MS)).subarray(seg.start * 3, seg.stop * 3);
            here = { diff: -1, at: position, led: 0, strip: [], app: [] };
            for (let i = 0; i < app.length; i++) {
              const diff = Math.abs(strip[i] - app[i]);
              if (diff > here.diff) {
                const led = Math.floor(i / 3);
                here = {
                  diff,
                  at: position,
                  led,
                  strip: Array.from(strip.subarray(led * 3, led * 3 + 3)),
                  app: Array.from(app.subarray(led * 3, led * 3 + 3))
                };
              }
            }
            if (here.diff <= MAX_CHANNEL_DIFF) break;
          }
          if (here.diff > worst.diff) worst = here;
        }
        checked++;
        if (worst.diff > MAX_CHANNEL_DIFF)
          failures.push(
            `#${fx} ${name}: off by ${worst.diff} at position ${worst.at}, LED ${worst.led}: strip ${worst.strip} app ${worst.app}`
          );
      }
    } finally {
      live.close();
    }
    console.log(
      `${device.name}: ${checked} effects checked at ${POSITIONS.length} positions each, ${failures.length} differ` +
        (skipped.length ? `; not drawn in the app (not checked): ${skipped.join(", ")}` : "")
    );
    expect(checked, "no Fest effect checked").toBeGreaterThan(0);
    expect(failures, "the strip and the stage editor draw these differently").toEqual([]);
  });
});

/** The strip's live view (1D, full length), with a way to wait for a frame newer than a moment. */
function liveFrames(host: string) {
  const ws = new WebSocket(`ws://${host}/ws`);
  ws.binaryType = "arraybuffer";
  let latest: { t: number; rgb: Uint8Array } | null = null;
  ws.onopen = () => ws.send(JSON.stringify({ lv: true }));
  ws.onmessage = (e) => {
    if (typeof e.data === "string") return;
    const bytes = new Uint8Array(e.data as ArrayBuffer);
    if (bytes[0] === 0x4c && bytes[1] === 1) latest = { t: Date.now(), rgb: bytes.slice(2) };
  };
  return {
    async after(t: number): Promise<Uint8Array> {
      const deadline = t + 5000;
      while (!latest || latest.t < t) {
        if (Date.now() > deadline) throw new Error(`${host}: no live frame`);
        await new Promise((r) => setTimeout(r, 10));
      }
      return latest.rgb;
    },
    close: () => ws.close()
  };
}
