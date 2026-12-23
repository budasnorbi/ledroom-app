import {
  DEFAULT_WLED_EFFECT,
  effectWithDefaults
} from "@backend/nest/features/led/effect-defaults";
import { expect, it } from "vitest";

it("a newly picked effect drops the old one's name, which would bring it back", () => {
  const old = { ...DEFAULT_WLED_EFFECT, fx: 3, fxName: "Fest Comet" };
  expect(effectWithDefaults("", 8, old).fxName).toBeUndefined();
  expect(effectWithDefaults("", 3, old).fxName).toBe("Fest Comet");
});
