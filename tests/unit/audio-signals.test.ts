import {
  audioBriFactor,
  encodeLane,
  levelAt,
  levelWindow,
  releasedLevelAt,
  songAudio
} from "@backend/nest/features/led/audio-signals";
import { mixBands } from "@render/utils/mix-bands";
import { describe, expect, it } from "vitest";

const RATE = 44100;
const sine = (hz: number, seconds: number, amp = 0.5) => {
  const out = new Float32Array(RATE * seconds);
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / RATE);
  return out;
};
const lane = (file: ReturnType<typeof mixBands>, field: string) =>
  Uint8Array.from(atob(file.stems.mix[field]), (c) => c.charCodeAt(0));
const mean = (xs: Uint8Array) => xs.slice(20).reduce((s, v) => s + v, 0) / (xs.length - 20);

describe("mix bands", () => {
  it("puts a tone in its band", () => {
    for (const [hz, band] of [
      [60, "low"],
      [800, "mid"],
      [8000, "high"]
    ] as const) {
      const bands = mixBands([sine(hz, 1)], RATE);
      const levels = { low: 0, mid: 0, high: 0 };
      for (const b of ["low", "mid", "high"] as const) levels[b] = mean(lane(bands, b));
      const loudest = Object.entries(levels).sort((a, b) => b[1] - a[1])[0][0];
      expect(loudest, `${hz} Hz`).toBe(band);
    }
  });
  it("makes 100 frames a second", () => {
    expect(lane(mixBands([sine(60, 2)], RATE), "low")).toHaveLength(200);
  });
});

describe("song signals", () => {
  const bytes = (values: number[]) => encodeLane(Uint8Array.from(values));
  const mix = {
    fps: 100,
    floorDb: -60,
    stems: { mix: { low: bytes([0, 255]), mid: bytes([10, 20]), high: bytes([5, 5]) } }
  };
  const stems = { fps: 100, floorDb: -60, stems: { drums: { kick: bytes([255, 0]) } } };

  it("takes stems first and the mix bands for the rest", () => {
    const audio = songAudio(stems, mix);
    expect(Array.from(audio.kick!)).toEqual([255, 0]);
    expect(Array.from(audio.bass!)).toEqual(Array.from(audio.low!));
    expect(audio.vocals).toBe(audio.mid);
  });
  it("is empty without files", () => {
    expect(songAudio(null, undefined)).toEqual({});
  });
  it("scales levels to the lane's loud level", () => {
    // 30 dB below the top (= 0) and the top (= 255)
    const audio = songAudio({
      fps: 100,
      floorDb: -60,
      stems: { mix: { low: bytes([127, 255, 255, 255]) } }
    });
    expect(audio.low![0]).toBeLessThan(3);
    expect(audio.low![1]).toBe(255);
  });
});

describe("levels", () => {
  const steps = Uint8Array.from([0, 255, 0, 0, 0, 0, 0, 0, 0, 0]);
  it("interpolates between frames", () => {
    expect(levelAt(steps, 5)).toBeCloseTo(0.5, 2);
    expect(levelAt(steps, 10)).toBe(1);
    expect(levelAt(steps, -5)).toBe(0);
  });
  it("falls back slowly with a release, instantly without", () => {
    expect(releasedLevelAt(steps, 30)).toBe(0);
    const held = releasedLevelAt(steps, 30, 50);
    expect(held).toBeCloseTo(Math.exp(-20 / 50), 2);
  });
  it("windows released levels exactly as each frame on its own would be", () => {
    let seed = 3;
    const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    // a drum-like lane: sharp hits, silence and noise
    const lane = Uint8Array.from({ length: 3000 }, () =>
      random() < 0.05 ? 255 : random() < 0.5 ? 0 : Math.floor(random() * 120)
    );
    const oneByOne = (fromMs: number, frames: number, stepMs: number, releaseMs: number) =>
      Array.from({ length: frames }, (_, i) =>
        Math.round(255 * releasedLevelAt(lane, fromMs + i * stepMs, releaseMs))
      );
    for (const releaseMs of [5, 20, 120, 400, 1000]) {
      for (let n = 0; n < 400; n++) {
        // anywhere in the song (fractional ms), before its start and in the tail after its end
        const fromMs = -2000 + random() * 34_000;
        const frames = 1 + Math.floor(random() * 16);
        expect(Array.from(levelWindow(lane, fromMs, frames, 10, releaseMs))).toEqual(
          oneByOne(fromMs, frames, 10, releaseMs)
        );
      }
      // a pitched deck's step (not one envelope frame) gives the same levels too
      expect(Array.from(levelWindow(lane, 1234.5, 8, 10.6, releaseMs))).toEqual(
        oneByOne(1234.5, 8, 10.6, releaseMs)
      );
    }
  });

  it("windows the coming frames", () => {
    expect(Array.from(levelWindow(steps, 0, 3, 10))).toEqual([0, 255, 0]);
  });
});

describe("brightness follow", () => {
  it("keeps the floor when silent and full brightness on a full signal", () => {
    expect(audioBriFactor(0, { amount: 1, floor: 0.2 })).toBeCloseTo(0.2);
    expect(audioBriFactor(1, { amount: 1, floor: 0.2 })).toBe(1);
    expect(audioBriFactor(0, { amount: 0, floor: 0 })).toBe(1);
    expect(audioBriFactor(0, { amount: 0.5, floor: 0 })).toBeCloseTo(0.5);
  });
});
