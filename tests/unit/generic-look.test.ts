import { EFFECTS } from "@backend/nest/features/led/effect-catalog";
import {
  BASS_CUT_MIN_MS,
  DropGuess,
  DROP_GUESS_BEATS,
  genericEffect,
  sectionAt,
  sectionsOf,
  type SectionKind
} from "@backend/nest/features/led/generic-look";
import type { Rgb } from "@backend/nest/features/led/led.types";
import type { Phrase } from "@backend/nest/features/rekordbox-analysis-parser/anlz-phrases";
import { renderFest } from "@render/utils/fest-render";
import { describe, expect, it } from "vitest";

const phrases = (...list: [Phrase["kind"], number][]) => {
  let beat = 1;
  return list.map(([kind, beats]) => {
    const p = { kind, label: kind, beat, endBeat: beat + beats, fillBeat: null };
    beat += beats;
    return p;
  });
};

describe("sectionsOf", () => {
  it("makes one build of the Up phrases before a chorus, a groove of others", () => {
    const sections = sectionsOf(
      phrases(["intro", 32], ["up", 32], ["up", 16], ["chorus", 32], ["chorus", 32], ["up", 16], ["down", 32], ["outro", 32]) // prettier-ignore
    );
    expect(sections.map((s) => [s.kind, s.from, s.to])).toEqual([
      ["intro", 0, 32],
      ["build", 32, 80],
      ["drop", 80, 144],
      ["groove", 144, 160],
      ["quiet", 160, 192],
      ["outro", 192, 224]
    ]);
    expect(sectionAt(sections, 80)?.kind).toBe("drop");
    expect(sectionAt(sections, 79.9)?.kind).toBe("build");
    expect(sectionAt(sections, -3)?.kind).toBe("intro");
    expect(sectionAt(sections, 500)?.kind).toBe("outro");
    expect(sectionAt([], 5)).toBeUndefined();
  });
});

describe("genericEffect", () => {
  const catalog = { effects: EFFECTS.map((e) => e.name), fxdata: EFFECTS.map((e) => e.data) };
  const RED: Rgb = [255, 0, 0];
  const BLUE: Rgb = [0, 0, 255];
  const at = (kind: SectionKind, beat: number) =>
    genericEffect(catalog, { kind, from: 0, to: 64 }, beat, [RED, BLUE])!;

  /** Light of the strip (0..1) at a beat, drawn like the firmware does. */
  const light = (kind: SectionKind, beat: number) => {
    const effect = at(kind, beat);
    const position = beat / effect.period!;
    const cycle = Math.floor(position);
    const rgb = renderFest({
      name: catalog.effects[effect.fx],
      effect,
      len: 120,
      cycle,
      frac: position - cycle,
      newCycle: false,
      palette: null
    })!;
    let sum = 0;
    for (let i = 0; i < rgb.length; i += 3) sum += Math.max(rgb[i], rgb[i + 1], rgb[i + 2]);
    return ((sum / 120 / 255) * effect.bri!) / 255;
  };
  /** Mean light over 8 beats. */
  const mean = (kind: SectionKind, from: number) =>
    Array.from({ length: 96 }, (_, i) => light(kind, from + i / 12)).reduce((a, b) => a + b) / 96;

  it("is dim in quiet parts, grows over a build and is brightest in the drop", () => {
    const of = Object.fromEntries(
      (["intro", "quiet", "groove", "build", "drop", "outro"] as const).map((k) => [
        k,
        [mean(k, 0), mean(k, 56)].map((v) => Math.round(v * 100) / 100)
      ])
    );
    expect(of.intro[0]).toBeLessThan(0.05);
    expect(of.outro[1]).toBeLessThan(0.05);
    expect(of.quiet[0]).toBeGreaterThan(0.1);
    expect(of.quiet[0]).toBeLessThan(0.3);
    expect(of.build[1]).toBeGreaterThan(3 * of.build[0]);
    expect(of.drop[0]).toBeGreaterThan(of.quiet[0]);
    expect(of.drop[0]).toBeGreaterThan(of.groove[0]);
  });

  it("hits on the beat in the drop and the groove", () => {
    expect(light("drop", 8)).toBeGreaterThan(3 * light("drop", 8.5));
    expect(light("groove", 8)).toBeGreaterThan(3 * light("groove", 9));
  });

  it("swaps the drop's colors every 8 bars", () => {
    expect([0, 31, 32, 63].map((b) => at("drop", b).col[0])).toEqual([RED, RED, BLUE, BLUE]);
  });

  it("is a pulse on a device without the look, null without any", () => {
    const old = { effects: ["Solid", "Fest Bump"], fxdata: ["", ""] };
    const quiet = { kind: "quiet", from: 0, to: 32 } as const;
    expect(genericEffect(old, quiet, 0, [RED, BLUE])).toMatchObject({ fx: 1, period: 2 });
    expect(genericEffect({ effects: ["Solid"], fxdata: [""] }, quiet, 0, [RED, BLUE])).toBeNull();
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
