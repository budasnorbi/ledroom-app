import { describe, expect, it } from "vitest";
import { HIGH_DELAY_MS, healthView } from "@renderer/utils/strip-health";

const health = (over: Partial<Parameters<typeof healthView>[0]>) => ({
  id: "d",
  name: "Strip",
  host: "10.0.0.5",
  connected: true,
  streaming: true,
  delayMs: 23,
  fps: 44,
  liveView: false,
  unknownEffectCount: 0,
  unknownEffects: [],
  ...over
});

describe("healthView", () => {
  it("reads down when unreachable", () => {
    const v = healthView(health({ connected: false, streaming: false }), null);
    expect(v.level).toBe("down");
    expect(v.text).toBe("offline");
    expect(v.details[0]).toContain("not reachable");
  });

  it("warns on a JSON-only link and shows 'JSON'", () => {
    const v = healthView(health({ streaming: false, delayMs: null }), null);
    expect(v.level).toBe("warn");
    expect(v.text).toBe("JSON");
  });

  it("reads ok with the measured delay", () => {
    const v = healthView(health({}), 20);
    expect(v.level).toBe("ok");
    expect(v.text).toBe("23 ms");
    expect(v.details.join()).toContain("44 fps");
  });

  it("warns over the high-delay threshold", () => {
    const v = healthView(health({ delayMs: HIGH_DELAY_MS + 1 }), null);
    expect(v.level).toBe("warn");
    expect(v.details.join()).toContain("Delay high");
  });

  it("warns on a spike against the recent low", () => {
    // 90 > 40*2 and 90-40 > 20
    const v = healthView(health({ delayMs: 90 }), 40);
    expect(v.level).toBe("warn");
    expect(v.details.join()).toContain("recent low 40 ms");
  });

  it("does not call a small rise a spike", () => {
    // 70 > 40*2 fails (70 < 80)
    expect(healthView(health({ delayMs: 70 }), 40).level).toBe("ok");
    // 55 > 40*2 fails; 45 = 25*2 - under both rules
    expect(healthView(health({ delayMs: 45 }), 25).level).toBe("ok");
  });

  it("explains live view costing airtime when it is on", () => {
    const v = healthView(health({ delayMs: 150, liveView: true }), null);
    expect(v.details.join()).toContain("live LED view");
  });

  it("counts unknown effects with a '+N' tail", () => {
    const v = healthView(
      health({ unknownEffectCount: 3, unknownEffects: ["Fest Alpha", "Fest Beta"] }),
      null
    );
    expect(v.level).toBe("warn");
    expect(v.details.join()).toContain(
      "3 effects on the strip are unknown to the app (Alpha, Beta +1)"
    );
  });
});
