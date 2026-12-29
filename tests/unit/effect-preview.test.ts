import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { PREVIEW_COLORS, previewFrame, previewPosition } from "@render/utils/effect-preview";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { describe, expect, it } from "vitest";

/** Every effect of the festival_fx usermod (WLED repo: usermods/festival_fx). */
const CLOCK_EFFECTS = [
  "Fest Strobe",
  "Fest Step Chase",
  "Fest Bump",
  "Fest Gate",
  "Fest Alt Strobe",
  "Fest Center Burst",
  "Fest Fill Up",
  "Fest Glitter",
  "Fest Color Step",
  "Fest Scanner",
  "Fest Shutter",
  "Fest Pulse Wave",
  "Fest Random Zones",
  "Fest Laser",
  "Fest Comet",
  "Fest Rainbow Strobe",
  "Fest Color Blocks",
  "Fest Twinkle",
  "Fest Ripple",
  "Fest Stack Strobe",
  "Fest Odd Even",
  "Fest Meteor",
  "Fest Bounce",
  "Fest Sinelon",
  "Fest Phaser",
  "Fest Bars",
  "Fest Waves",
  "Fest Noise",
  "Fest Fire",
  "Fest Heartbeat",
  "Fest Lightning",
  "Fest Meter",
  "Fest Ramp",
  "Beat Blink",
  "Beat Strobe",
  "Beat Breathe",
  "Beat Fade",
  "Beat Colorloop",
  "Beat Rainbow",
  "Beat Running",
  "Beat Chase",
  "Beat Scan",
  "Beat Scan Dual",
  "Beat Wipe",
  "Beat Sweep",
  "Beat Running Dual",
  "Beat Tri Wipe",
  "Beat Theater",
  "Beat Dynamic"
];
const effect = { ...DEFAULT_WLED_EFFECT, col: PREVIEW_COLORS, clock: true, period: 1 };

describe("previewPosition", () => {
  const song = (heardMs: number, playing = true) =>
    useWavesurferStore.setState({
      ...{ bpm: 120, tempo: null, barTimesMs: [1000, 3000] },
      ...{ ws: { isPlaying: () => playing } as never, heardTimeMs: () => heardMs }
    });

  it("follows the bars of the playing song", () => {
    song(1000);
    expect(previewPosition(777, 4)).toBe(0);
    song(4000); // 6 beats after the first bar
    expect(previewPosition(777, 4)).toBe(1.5);
    song(500); // a beat before it
    expect(previewPosition(777, 4)).toBe(0.75);
  });

  it("runs by the clock at the song's tempo while it is paused", () => {
    song(4000, false);
    expect(previewPosition(3000, 4)).toBe(1.5);
  });
});

describe("previewFrame", () => {
  it("draws every clock effect", () => {
    for (const name of CLOCK_EFFECTS) {
      // over 16 cycles: step patterns (Gate) light only some cycles
      const frames = Array.from({ length: 32 }, (_, k) =>
        previewFrame(name, effect, 36, k * 0.53, k === 0)
      );
      expect(
        frames.every((f) => f?.length === 36 * 3),
        name
      ).toBe(true);
      // something is lit at some point of the cycle
      expect(
        frames.some((f) => f!.some((v) => v > 0)),
        name
      ).toBe(true);
    }
  });

  it("shows Solid as its color and has no preview for other effects", () => {
    const solid = previewFrame("Solid", effect, 4, 0, true)!;
    expect(Array.from(solid.slice(0, 3))).toEqual(effect.col[0]);
    expect(previewFrame("Blink", effect, 36, 0, true)).toBeNull();
  });

  it("moves: Beat Scan's dot changes place over the cycle", () => {
    const lit = (pos: number) =>
      previewFrame("Beat Scan", effect, 36, pos, false)!.findIndex((v) => v > 0);
    expect(lit(0.1)).not.toBe(lit(0.4));
  });
});
