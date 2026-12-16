import { describe, expect, it } from "vitest";
import { EFFECTS } from "@backend/nest/features/led/effect-catalog";
import { colorLabel, paramHelp, paramLabel } from "@render/utils/param-help";

describe("paramHelp", () => {
  it("explains every slider, switch and color of every effect", () => {
    const missing: string[] = [];
    for (const def of EFFECTS) {
      const { sliders, options, colors } = def.controls;
      const params = [
        ...sliders.filter((s) => s.key !== "sx").map((s) => [s.key, s.label]),
        ...options.filter((o) => !/^palette$/i.test(o.label)).map((o) => [o.key, o.label]),
        ...colors.map((c) => [`col${c.index}`, c.label])
      ];
      for (const [key, label] of params) {
        // the bare key's fallback text says nothing about the effect
        if (paramHelp(key, label, def.name) === paramHelp(key, "\u0000"))
          missing.push(`${def.name}: ${label}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("takes an effect's own meaning over the label's general one", () => {
    expect(paramHelp("c3", "Pulse", "Fest Meter")).toMatch(/extra height/);
    expect(paramHelp("c3", "Pulse", "Fest Spotlight")).toMatch(/dims between beats/);
  });

  it("explains the app's own parameters", () => {
    expect(paramHelp("period", "Period (beats)")).toMatch(/beats/);
    expect(paramHelp("bri", "Brightness")).toMatch(/bright/);
  });
});

describe("labels", () => {
  it("renames jargon and keeps plain labels", () => {
    expect(paramLabel("Duty")).toBe("On time");
    expect(paramLabel("Rate (no clock)")).toBe("Speed");
    expect(paramLabel("Width")).toBe("Width");
  });

  it("names color slots", () => {
    expect(colorLabel("Bg")).toBe("Background");
    expect(colorLabel("Fx")).toBe("Color");
    expect(colorLabel("Sparkle")).toBe("Sparkle color");
    expect(colorLabel("2")).toBe("Color 2");
  });
});
