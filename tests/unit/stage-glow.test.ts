import { glowByBrightest } from "@render/components/Stage3D";
import { LuminosityHighPassShader } from "three/examples/jsm/shaders/LuminosityHighPassShader.js";
import { expect, it } from "vitest";

// after an upgrade of three.js the replacement could miss, and blue would stop glowing again
it("the 3D stage's glow goes by the brightest channel, so every color glows alike", () => {
  const shader = glowByBrightest(LuminosityHighPassShader.fragmentShader);
  expect(shader).toContain("float v = max( texel.r, max( texel.g, texel.b ) );");
  expect(shader).not.toContain("luminance(");
});
