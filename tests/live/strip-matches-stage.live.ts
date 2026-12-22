/**
 * Does the strip play exactly what the stage editor shows? Two checks against the
 * real strips (run with `pnpm test:live`, the strips switched on):
 *
 * 1. Every saved region's effect number is, on each strip it plays on, the effect
 *    named in the show (fxName). A firmware with another effect order moves the
 *    numbers; regions left on the old ones play some other effect.
 * 2. While a show plays: a live frame from each strip equals what the stage
 *    editor's renderer (renderFest) draws for the segments on air, brightness included.
 *
 * The show database is read only (node:sqlite), so the app may run meanwhile.
 * LEDROOM_DB overrides its path.
 */
import { WledClient } from "@backend/nest/features/led/wled.client";
import type { WledCatalog, WledDevice, WledEffect } from "@backend/nest/features/led/led.types";
import { canRenderInApp, paletteLut, renderFest } from "@render/utils/fest-render";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const DB_PATH =
  process.env.LEDROOM_DB ?? path.join(process.env.APPDATA ?? "", "LEDroom", "ledroom-timeline.db");
/** Most relative error of a fitted frame (0.5% seen on a matching strip; rounding, timing). */
const MAX_FRAME_ERROR = 0.05;
/** Most difference between the fitted brightness and the segment's (0..1). */
const MAX_BRI_ERROR = 0.05;
/** Cycles searched for the strip's clock (regions start at cycle 0; noise and sparks depend on it). */
const MAX_CYCLE = 256;
/** Captures tried per strip for one where no slider moved meanwhile. */
const STEADY_ATTEMPTS = 10;

interface Seg {
  id: number;
  start: number;
  stop: number;
  on: boolean;
  bri: number;
  fx: number;
  sx: number;
  ix: number;
  c1: number;
  c2: number;
  c3: number;
  pal: number;
  o1: boolean;
  o2: boolean;
  o3: boolean;
  rev: boolean;
  mi: boolean;
  col: number[][];
}

const client = new WledClient();
const online: { device: WledDevice; catalog: WledCatalog }[] = [];

beforeAll(async () => {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const devices = db.prepare("SELECT id, name, host, mac FROM devices").all() as unknown as WledDevice[];
  db.close();
  for (const device of devices) {
    const catalog = await client.getCatalog(device, true).catch(() => null);
    if (catalog && !catalog.offline) online.push({ device, catalog });
    else console.warn(`${device.name} (${device.host}) does not answer: not checked`);
  }
});
afterAll(() => client.onModuleDestroy());

describe.skipIf(!fs.existsSync(DB_PATH))("the strip plays what the stage editor shows", () => {
  it("every region's effect number is its named effect on each strip it plays on", () => {
    expect(online.length, "no strip answers").toBeGreaterThan(0);
    const db = new DatabaseSync(DB_PATH, { readOnly: true });
    const regions = db
      .prepare(
        "SELECT songId, startMs, deviceId, allStrips, effect FROM regions WHERE parentId IS NULL"
      )
      .all() as { songId: string; startMs: number; deviceId: string; allStrips: number; effect: string }[];
    db.close();
    const wrong: string[] = [];
    for (const r of regions) {
      const effect = JSON.parse(r.effect) as WledEffect | null;
      if (!effect?.fxName) continue;
      for (const { device, catalog } of online) {
        if (r.deviceId !== device.id && !r.allStrips) continue;
        const plays = catalog.effects[effect.fx];
        if (plays !== effect.fxName)
          wrong.push(
            `song ${r.songId} at ${(r.startMs / 1000).toFixed(1)} s: "${effect.fxName}" is #${catalog.effects.indexOf(effect.fxName)} on ${device.name}, the region sends #${effect.fx} ("${plays}")`
          );
      }
    }
    expect(wrong, `${wrong.length} regions play another effect than they show`).toEqual([]);
  });

  it("a live frame of each strip is what the stage editor draws (play a show first)", async () => {
    expect(online.length, "no strip answers").toBeGreaterThan(0);
    const report: string[] = [];
    const failures: string[] = [];
    for (const { device, catalog } of online) {
      // state, frame, state: a segment that changed in between (curves move sliders
      // all the time) is left out, so try a few captures until one is steady
      let attempt = 0;
      let before: Seg[];
      let frame: Uint8Array;
      let after: Seg[];
      do {
        before = await segments(device.host);
        frame = await liveFrame(device.host);
        after = await segments(device.host);
      } while (++attempt < STEADY_ATTEMPTS && JSON.stringify(before) !== JSON.stringify(after));
      if (frame.length !== catalog.ledCount * 3) {
        report.push(`${device.name}: live view downsampled (${frame.length / 3} of ${catalog.ledCount} LEDs), not checked`);
        continue;
      }
      const lit = before.filter((s) => s.on && s.bri > 0);
      for (const seg of lit) {
        const name = catalog.effects[seg.fx];
        const label = `${device.name} seg ${seg.id} "${name}"`;
        if (JSON.stringify(after.find((s) => s.id === seg.id)) !== JSON.stringify(seg)) {
          report.push(`${label}: changed while captured ${attempt} times, not checked`);
          continue;
        }
        // layered segments mix on the strip: only a segment alone on its LEDs is comparable
        if (lit.some((o) => o !== seg && o.start < seg.stop && seg.start < o.stop)) {
          report.push(`${label}: overlaps another lit segment, not checked`);
          continue;
        }
        if (!name?.startsWith("Fest ") || !canRenderInApp(name) || seg.mi) {
          report.push(`${label}: not a Fest effect, not checked`);
          continue;
        }
        const onStrip = frame.subarray(seg.start * 3, seg.stop * 3);
        // a strobe between flashes: black fits any dark moment, so it proves nothing
        if (onStrip.every((v) => v === 0)) {
          report.push(`${label}: dark at this moment, not checked`);
          continue;
        }
        const fit = bestFit(onStrip, (cycle, frac) => drawSegment(seg, name, catalog, cycle, frac));
        const bri = seg.bri / 255;
        const line = `${label}: error ${(fit.error * 100).toFixed(1)}% at cycle ${fit.cycle}+${fit.frac.toFixed(3)}, brightness ${fit.scale.toFixed(3)} (segment ${bri.toFixed(3)})`;
        report.push(line);
        if (fit.error > MAX_FRAME_ERROR || Math.abs(fit.scale - bri) > MAX_BRI_ERROR)
          failures.push(line);
      }
    }
    console.log(report.join("\n"));
    expect(
      report.some((l) => l.includes("error")),
      `nothing on air to compare:\n${report.join("\n")}`
    ).toBe(true);
    expect(failures, "the strip draws something else than the stage editor").toEqual([]);
  });
});

async function segments(host: string): Promise<Seg[]> {
  const res = await fetch(`http://${host}/json/state`, { signal: AbortSignal.timeout(3000) });
  return ((await res.json()) as { seg: Seg[] }).seg;
}

/** One live-view frame over the WebSocket: RGB per LED (1D frames only). */
function liveFrame(host: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${host}/ws`);
    ws.binaryType = "arraybuffer";
    const timer = setTimeout(() => (ws.close(), reject(new Error(`${host}: no live frame`))), 5000);
    ws.onopen = () => ws.send(JSON.stringify({ lv: true }));
    ws.onmessage = (e) => {
      if (typeof e.data === "string") return;
      const bytes = new Uint8Array(e.data as ArrayBuffer);
      if (bytes[0] !== 0x4c || bytes[1] !== 1) return; // 'L', version 1
      clearTimeout(timer);
      ws.close();
      resolve(bytes.slice(2));
    };
    ws.onerror = () => (clearTimeout(timer), reject(new Error(`${host}: WebSocket failed`)));
  });
}

/** The segment as the stage editor draws it, at full brightness. */
function drawSegment(seg: Seg, name: string, catalog: WledCatalog, cycle: number, frac: number) {
  const col = seg.col.map((c) => c.slice(0, 3)) as WledEffect["col"];
  const effect = { ...seg, col } as unknown as WledEffect;
  const len = seg.stop - seg.start;
  const palette = paletteLut(seg.pal, catalog.paletteDefs[String(seg.pal)], col);
  const out = renderFest({ name, effect, len, cycle, frac, palette, newCycle: false });
  if (out && seg.rev) {
    const flipped = new Uint8Array(out.length);
    for (let i = 0; i < len; i++) flipped.set(out.subarray(i * 3, i * 3 + 3), (len - 1 - i) * 3);
    return flipped;
  }
  return out;
}

/** The clock position whose drawing fits the strip best, with the brightness scale fitted too. */
function bestFit(strip: Uint8Array, draw: (cycle: number, frac: number) => Uint8Array | null) {
  let best = { error: Infinity, scale: 0, cycle: 0, frac: 0 };
  const tryAt = (cycle: number, frac: number) => {
    const app = draw(cycle, frac);
    if (!app) return;
    let da = 0;
    let aa = 0;
    let dd = 0;
    for (let i = 0; i < app.length; i++) {
      da += strip[i] * app[i];
      aa += app[i] * app[i];
      dd += strip[i] * strip[i];
    }
    const scale = aa ? da / aa : 0;
    const rest = Math.max(0, dd - 2 * scale * da + scale * scale * aa);
    const error = dd ? Math.sqrt(rest / dd) : aa ? 1 : 0;
    if (error < best.error) best = { error, scale, cycle, frac };
  };
  for (let cycle = 0; cycle < MAX_CYCLE; cycle++) for (let f = 0; f < 1; f += 0.01) tryAt(cycle, f);
  const { cycle, frac } = best;
  for (let f = Math.max(0, frac - 0.01); f < Math.min(1, frac + 0.01); f += 0.0005) tryAt(cycle, f);
  return best;
}
