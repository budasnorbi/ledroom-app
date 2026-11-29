import {
  BASS_CUT_MIN_MS,
  DropGuess,
  DROP_GUESS_BEATS,
  genericEffect
} from "@backend/nest/features/led/generic-look";
import { describe, expect, it } from "vitest";

describe("genericEffect", () => {
  const catalog = {
    effects: ["Solid", "Fest Pulse Wave", "Fest Bump"],
    fxdata: ["", "!,!;!,!;;;sx=40", ""]
  };

  it("makes the calm pulse and the drop look on the cycle clock", () => {
    expect(genericEffect(catalog, false)).toMatchObject({ fx: 1, sx: 40, clock: true, period: 2 });
    expect(genericEffect(catalog, true)).toMatchObject({ fx: 2, clock: true, period: 1, bri: 255 });
  });

  it("is null on a device without the effects", () => {
    expect(genericEffect({ effects: ["Solid"], fxdata: [""] }, false)).toBeNull();
  });
});

describe("DropGuess", () => {
  const beatMs = 500;

  it("guesses a drop when the bass comes back after a long cut, for 8 bars", () => {
    const g = new DropGuess();
    expect(g.update(0.05, 0, beatMs)).toBe(false);
    expect(g.update(0.05, BASS_CUT_MIN_MS, beatMs)).toBe(false);
    expect(g.update(0.5, BASS_CUT_MIN_MS + 100, beatMs)).toBe(true);
    const end = BASS_CUT_MIN_MS + 100 + DROP_GUESS_BEATS * beatMs;
    expect(g.update(0.5, end - 1, beatMs)).toBe(true);
    expect(g.update(0.5, end, beatMs)).toBe(false);
  });

  it("ignores quick swipes and knobs in between (hysteresis)", () => {
    const g = new DropGuess();
    g.update(0.05, 0, beatMs);
    expect(g.update(0.5, 500, beatMs)).toBe(false);
    g.update(0.05, 1000, beatMs);
    expect(g.update(0.3, 5000, beatMs)).toBe(false); // not back yet
    expect(g.update(0.45, 5100, beatMs)).toBe(true);
  });

  it("guesses nothing while the knob is unknown", () => {
    const g = new DropGuess();
    expect(g.update(NaN, 0, beatMs)).toBe(false);
    expect(g.update(NaN, 10_000, beatMs)).toBe(false);
  });
});
