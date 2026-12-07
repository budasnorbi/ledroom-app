import { describe, expect, it } from "vitest";
import { HIGH_HZ, LOW_HZ, mixBands } from "@renderer/utils/mix-bands";
import { AUDIO_FPS } from "@backend/nest/features/led/audio-signals";

const decode = (b64: string) => {
  const bin = atob(b64);
  return Array.from({ length: bin.length }, (_, i) => bin.charCodeAt(i));
};

describe("mixBands", () => {
  const rate = 48_000;
  const frames = 2 * AUDIO_FPS;

  it("exposes the documented crossovers", () => {
    expect(LOW_HZ).toBe(150);
    expect(HIGH_HZ).toBe(2500);
  });

  it("gives one frame per AUDIO_FPS of audio", () => {
    const env = mixBands([new Float32Array(rate * 2)], rate);
    expect(env.fps).toBe(AUDIO_FPS);
    expect(decode(env.stems.mix.low)).toHaveLength(frames);
  });

  it("reads silence as the floor (byte 0)", () => {
    const env = mixBands([new Float32Array(rate)], rate);
    for (const lane of Object.values(env.stems.mix)) {
      expect(decode(lane).every((b) => b === 0)).toBe(true);
    }
  });

  it("puts a steady DC signal in the low band only", () => {
    const dc = new Float32Array(rate).fill(1);
    const env = mixBands([dc], rate);
    const low = decode(env.stems.mix.low);
    const mid = decode(env.stems.mix.mid);
    const high = decode(env.stems.mix.high);
    // settled part of the frame: lows full, nothing above the crossover
    expect(low[low.length - 1]).toBeGreaterThan(250);
    expect(mid[mid.length - 1]).toBeLessThan(10);
    expect(high[high.length - 1]).toBeLessThan(10);
  });

  it("averages several channels to the mix", () => {
    const loud = new Float32Array(rate).fill(1);
    const quiet = new Float32Array(rate).fill(0);
    const solo = decode(mixBands([loud], rate).stems.mix.low).at(-1)!;
    const mixed = decode(mixBands([loud, quiet], rate).stems.mix.low).at(-1)!;
    // half-amplitude mix: -6 dB, clearly below full scale but still loud
    expect(mixed).toBeLessThan(solo);
    expect(mixed).toBeGreaterThan(200);
  });
});
