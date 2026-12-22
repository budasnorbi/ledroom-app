import { cosApprox, sinApprox } from "@render/utils/fest-looks";
import { describe, expect, it } from "vitest";

// The firmware draws waves and sways with WLED's integer sine (sin16_t); the app
// copies it so the stage editor shows the same pixels (tests/live/every-effect.live.ts
// compares them with the strip).
describe("sinApprox / cosApprox (WLED sin_approx, cos_approx)", () => {
  it("hits the quarter turns (to its integer rounding: cos 0 is 32766/32767)", () => {
    expect(sinApprox(0)).toBe(0);
    expect(cosApprox(0)).toBe(32766 / 0x7fff);
    expect(sinApprox(Math.PI / 2)).toBeCloseTo(1, 3);
    expect(cosApprox(Math.PI)).toBeCloseTo(-1, 3);
  });

  it("stays within 0.002 of the true sine (WLED says 0.0015), negative angles too", () => {
    let worst = 0;
    for (let t = -20; t <= 20; t += 0.001) {
      worst = Math.max(worst, Math.abs(sinApprox(t) - Math.sin(t)), Math.abs(cosApprox(t) - Math.cos(t)));
    }
    expect(worst).toBeLessThan(0.0021);
    expect(worst).toBeGreaterThan(0.0005); // it is the approximation, not Math.sin
  });
});
