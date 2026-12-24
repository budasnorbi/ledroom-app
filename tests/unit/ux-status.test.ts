import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import type { DeviceHealth, WledCatalog } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import type { WledClient } from "@backend/nest/features/led/wled.client";
import type { WledDiscovery } from "@backend/nest/features/led/wled.discovery";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { effectIssue } from "@render/utils/effect-status";
import { canRenderInApp } from "@render/utils/fest-render";
import { regionSpanText } from "@render/utils/region-span";
import { healthView } from "@render/utils/strip-health";
import { describe, expect, it } from "vitest";

describe("canRenderInApp", () => {
  it("knows generated looks and hand-written effects", () => {
    expect(canRenderInApp("Fest Clouds Gate")).toBe(true);
    expect(canRenderInApp("Fest Twinkle")).toBe(true);
  });
  it("flags festival_fx effects from other firmware", () => {
    expect(canRenderInApp("Fest Cloud In")).toBe(false);
  });
  it("doesn't flag stock WLED effects", () => {
    expect(canRenderInApp("Rainbow")).toBe(true);
  });
});

describe("effectIssue", () => {
  const catalog = (effects: string[]) => ({ effects }) as Pick<WledCatalog, "effects">;
  const region = (fx: number, fxName?: string) => ({
    effect: { ...DEFAULT_WLED_EFFECT, fx, fxName }
  });

  it("reports an effect whose slot now holds another one", () => {
    expect(effectIssue(region(1, "Fest Clouds Gate"), catalog(["Solid", "Fest Cloud In"]))).toEqual(
      { kind: "missing", expected: "Fest Clouds Gate", onDevice: "Fest Cloud In" }
    );
  });
  it("reports an effect the app can't draw", () => {
    expect(effectIssue(region(1), catalog(["Solid", "Fest Cloud In"]))).toEqual({
      kind: "noPreview",
      onDevice: "Fest Cloud In"
    });
  });
  it("is quiet when all matches, or while the catalog loads", () => {
    expect(
      effectIssue(region(1, "Fest Clouds Gate"), catalog(["Solid", "Fest Clouds Gate"]))
    ).toBeNull();
    expect(effectIssue(region(1, "Fest Clouds Gate"), undefined)).toBeNull();
  });
});

describe("regionSpanText", () => {
  const bars = [0, 2000, 4000, 6000, 8000];
  it("counts bars and gives the times", () => {
    expect(regionSpanText({ startMs: 2000, endMs: 6000 }, bars)).toBe("2 bars · 0:02.0–0:06.0");
    expect(regionSpanText({ startMs: 1990, endMs: 4010 }, bars)).toBe("1 bar · 0:02.0–0:04.0");
    expect(regionSpanText({ startMs: 2500, endMs: 3500 }, bars)).toMatch(/^under 1 bar/);
  });
  it("gives only the times without bar lines", () => {
    expect(regionSpanText({ startMs: 61_000, endMs: 62_500 }, [])).toBe("1:01.0–1:02.5");
  });
});

describe("healthView", () => {
  const base: DeviceHealth = {
    id: "a",
    name: "strip 1",
    host: "10.0.0.1",
    connected: true,
    streaming: true,
    delayMs: 20,
    fps: 42,
    liveView: false,
    unknownEffects: [],
    unknownEffectCount: 0
  };
  it("is fine for a streaming strip with a low delay", () => {
    expect(healthView(base, 18)).toMatchObject({ level: "ok", text: "20 ms" });
  });
  it("is down when unreachable", () => {
    expect(healthView({ ...base, connected: false, streaming: false }, null).level).toBe("down");
  });
  it("warns on a high delay, naming the live view when it is on", () => {
    const v = healthView({ ...base, delayMs: 400, liveView: true }, 20);
    expect(v.level).toBe("warn");
    expect(v.details.join(" ")).toMatch(/live LED view/);
  });
  it("warns on a spike against the recent low", () => {
    expect(healthView({ ...base, delayMs: 60 }, 20).level).toBe("warn");
    expect(healthView({ ...base, delayMs: 30 }, 20).level).toBe("ok");
  });
  it("warns about unknown effects", () => {
    const v = healthView({ ...base, unknownEffects: ["Fest Cloud In"], unknownEffectCount: 3 }, 20);
    expect(v.level).toBe("warn");
    expect(v.details.join(" ")).toMatch(/3 effects .*Cloud In \+2/);
  });
});

describe("LedService.deviceHealth", () => {
  it("reports link status and effects the app doesn't know", () => {
    const timeline = new InMemoryTimelineRepository();
    const device = timeline.upsertDevice({
      name: "strip 1",
      host: "10.0.0.1",
      mac: null,
      latencyMs: 0,
      idle: "off",
      x: null,
      y: null,
      rotation: 0
    });
    const wled = {
      connect: () => {},
      onLive: () => () => {},
      onCatalogChanged: () => () => {},
      onSegments: () => () => {},
      onOwnSegmentsChanged: () => () => {},
      status: () => ({ connected: true, streaming: true, delayMs: 21, fps: 40 }),
      cachedCatalog: () => ({
        effects: ["Solid", "Rainbow", "Fest Clouds Gate", "Fest Cloud In", "Fest Twin Clouds Fade"]
      })
    } as unknown as WledClient;
    const discovery = { onFound: () => () => {} } as unknown as WledDiscovery;
    const led = new LedService(
      new TransportService(),
      timeline,
      wled,
      discovery,
      new LayerSegments(wled)
    );
    expect(led.deviceHealth()).toEqual([
      {
        id: device.id,
        name: "strip 1",
        host: "10.0.0.1",
        connected: true,
        streaming: true,
        delayMs: 21,
        fps: 40,
        liveView: false,
        unknownEffects: ["Fest Cloud In", "Fest Twin Clouds Fade"],
        unknownEffectCount: 2
      }
    ]);
  });
});
