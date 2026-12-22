import type { Region } from "@backend/nest/features/led/led.types";
import { regionNoteMessage } from "@render/utils/region-note";
import { describe, expect, it } from "vitest";

const region: Region = {
  id: "r1",
  songId: "236069467",
  label: "Vocal: Glow",
  startMs: 1000,
  endMs: 9000,
  deviceId: "d",
  segId: 0,
  layer: 2,
  effect: {
    fx: 7,
    sx: 200,
    ix: 128,
    period: 4,
    o2: true,
    col: [
      [255, 0, 40],
      [0, 0, 0],
      [170, 0, 255]
    ]
  },
  automation: { bri: [{ t: 0, v: 0 }] }
} as Region;

describe("regionNoteMessage (a region note pasted into the Claude chat)", () => {
  it("carries the song, region, place, effect, curves, the generator's reason and the note", () => {
    const text = regionNoteMessage(region, "  too much glow \n", {
      span: "2 bars · 0:01.0–0:09.0",
      effectName: "Glow",
      why: "vocal line bars 21-37"
    });
    expect(text).toBe(
      [
        "LEDroom region note",
        'Song 236069467 · region r1 "Vocal: Glow" · layer 3 · 2 bars · 0:01.0–0:09.0',
        "Effect: Glow · period 4 beats, sx 200, ix 128, o2 · colors #ff0028 #000000 #aa00ff",
        "Curves: bri",
        "Generator: vocal line bars 21-37",
        "",
        "Note: too much glow"
      ].join("\n")
    );
  });

  it("carries the playhead and every other region on air then, lowest layer first", () => {
    const glitter = {
      ...region,
      id: "r2",
      label: "Glitter",
      layer: 1,
      startMs: 4000,
      endMs: 12000,
      automation: undefined,
      effect: { ...region.effect, fx: 224, period: undefined, o2: false }
    } as Region;
    const base = { ...glitter, id: "r3", label: "Base", layer: 0, hidden: true } as Region;
    const text = regionNoteMessage(region, "x", {
      span: "",
      effectName: "Glow",
      atMs: 5000,
      onAir: [
        { region: glitter, effectName: "Glitter" },
        { region: base, effectName: "Pulse" }
      ]
    });
    expect(text).toContain("Playhead 0:05.0 (inside this region), also on air then:");
    const lines = text.split("\n");
    const at = lines.findIndex((l) => l.startsWith("Playhead"));
    expect(lines[at + 1]).toBe(
      '- layer 1 · region r3 "Base" · 0:04.0–0:12.0 · Pulse · sx 200, ix 128 · colors #ff0028 #000000 #aa00ff · hidden'
    );
    expect(lines[at + 2]).toContain('- layer 2 · region r2 "Glitter"');

    const alone = regionNoteMessage(region, "x", { span: "", atMs: 20000, onAir: [] });
    expect(alone).toContain("Playhead 0:20.0 (outside this region), nothing else on air then");
  });

  it("says when the region is a linked copy or hidden", () => {
    const text = regionNoteMessage({ ...region, parentId: "p1", hidden: true }, "x", {
      span: "",
      originalLabel: "Drop"
    });
    expect(text).toContain('Linked copy of p1 ("Drop")');
    expect(text).toContain("Hidden (eye off): plays nothing");
    expect(text).not.toContain("Generator:");
  });
});
