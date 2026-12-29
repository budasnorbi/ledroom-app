import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import type { WledClient } from "@backend/nest/features/led/wled.client";
import type { WledDiscovery } from "@backend/nest/features/led/wled.discovery";
import { describe, expect, it } from "vitest";

function service() {
  const timeline = new InMemoryTimelineRepository();
  const client = {
    onCatalogChanged: () => () => {},
    onSegments: () => () => {},
    onOwnSegmentsChanged: () => () => {},
    onLive: () => () => {}
  } as unknown as WledClient;
  const discovery = { onFound: () => () => {} } as unknown as WledDiscovery;
  const led = new LedService(
    new TransportService(),
    timeline,
    client,
    discovery,
    new LayerSegments(client)
  );
  return { led, timeline };
}

const base = { songId: "s" };

it("LedService.getShowDoubts leaves out songs the DJ has approved or edited", () => {
  const { led, timeline } = service();
  for (const id of ["a", "b", "c"]) timeline.saveSongData("showDoubts", id, ["arrangement"]);
  timeline.saveSongSettings({ songId: "b", palette: null, review: "approved" } as never);
  timeline.saveSongSettings({ songId: "c", palette: null, review: "edited" } as never);
  expect(led.getShowDoubts()).toEqual({ a: ["arrangement"] });
});

describe("LedService.getGeneratedShow (the generator's half of a correction pair)", () => {
  it("is null for a song the generator never wrote", () => {
    expect(service().led.getGeneratedShow("s")).toBeNull();
  });

  it("returns the generated show with linked copies resolved to their original's look", () => {
    const { led, timeline } = service();
    const effect = { ...DEFAULT_WLED_EFFECT, fx: 7 };
    timeline.saveSongData("generatedShows", "s", {
      at: "2026-12-21T02:00:00.000Z",
      regions: [
        { ...base, id: "p", label: "Drop", startMs: 0, endMs: 1000, effect },
        { ...base, id: "c", startMs: 2000, endMs: 3000, parentId: "p" }
      ],
      reasons: [{ why: "drop sound 1" }, { why: "drop sound 1, again" }]
    });

    const show = led.getGeneratedShow("s");

    expect(show?.at).toBe("2026-12-21T02:00:00.000Z");
    expect(show?.regions.map((r) => [r.id, r.effect.fx])).toEqual([
      ["p", 7],
      ["c", 7]
    ]);
    // the generator's reasons by region id, for the region note to Claude
    expect(show?.why).toEqual({ p: "drop sound 1", c: "drop sound 1, again" });
  });
});
