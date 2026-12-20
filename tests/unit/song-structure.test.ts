import {
  beatFeatures,
  detectStructure,
  energyBetween,
  blockBoundaries,
  type BeatFeatures
} from "@render/utils/song-structure";
import { describe, expect, it } from "vitest";

/** Levels per beat from segments: [beats, loud, bass]. */
function features(...segments: [number, number, number][]): BeatFeatures {
  const loud: number[] = [];
  const bass: number[] = [];
  for (const [n, l, b] of segments) {
    for (let i = 0; i < n; i++) {
      loud.push(l);
      bass.push(b);
    }
  }
  return { loud, bass };
}

describe("blockBoundaries", () => {
  it("cuts 4-bar blocks from the first downbeat", () => {
    expect(blockBoundaries(0, 70)).toEqual([0, 16, 32, 48, 64, 70]);
    expect(blockBoundaries(3, 40)).toEqual([0, 3, 19, 35, 40]);
  });
});

describe("detectStructure", () => {
  // intro 64 · build 32 · drop 64 · breakdown 64 · build 32 · drop 64 · outro 32
  const song = features(
    [64, 0.4, 0.3],
    [32, 0.6, 0.2],
    [64, 1, 1],
    [64, 0.35, 0.2],
    [32, 0.6, 0.2],
    [64, 1, 1],
    [32, 0.4, 0.3]
  );

  it("finds the drops, their build-ups and the calm parts", () => {
    const { kind } = detectStructure(song);
    expect(kind[10]).toBe("calm");
    expect(kind[70]).toBe("build");
    expect(kind[95]).toBe("build");
    expect(kind[96]).toBe("drop");
    expect(kind[159]).toBe("drop");
    expect(kind[170]).toBe("calm");
    expect(kind[256]).toBe("drop");
    expect(kind[330]).toBe("calm");
  });

  it("starts a drop on the bar where the bass comes in, also between blocks", () => {
    // the drop comes 2 bars after a block start
    const late = features([72, 0.4, 0.3], [32, 0.6, 0.2], [64, 1, 1], [64, 0.35, 0.2]);
    const { kind } = detectStructure(late);
    expect(kind[103]).toBe("build");
    expect(kind[104]).toBe("drop");
  });

  it("keeps a drop with a short dip in it as one drop", () => {
    const loud = [...song.loud];
    const bass = [...song.bass];
    loud.fill(0.4, 112, 128); // a 4-bar break in the first drop
    bass.fill(0.2, 112, 128);
    const { kind } = detectStructure({ loud, bass });
    expect(kind.slice(96, 160).every((k) => k === "drop")).toBe(true);
  });

  it("keeps a short loud moment in a calm part calm", () => {
    const loud = [...song.loud];
    const bass = [...song.bass];
    loud.fill(1, 16, 24);
    bass.fill(1, 16, 24);
    const { kind } = detectStructure({ loud, bass });
    expect(kind[20]).toBe("calm");
  });

  it("marks quiet beats inside a drop as breaks", () => {
    const loud = [...song.loud];
    loud[120] = 0.3;
    const { gap } = detectStructure({ loud, bass: song.bass });
    expect(gap[120]).toBe(true);
    expect(gap[121]).toBe(false);
  });
});

describe("beatFeatures", () => {
  it("measures loudness and bass per beat", () => {
    const rate = 8000;
    const beatMs = [0, 500, 1000];
    const samples = new Float32Array(rate * 1.5);
    for (let i = 0; i < samples.length; i++) {
      const t = i / rate;
      // beat 0 silent, beat 1 a 2 kHz tone (no bass), beat 2 a 60 Hz tone
      if (t >= 0.5 && t < 1) samples[i] = 0.5 * Math.sin(2 * Math.PI * 2000 * t);
      if (t >= 1) samples[i] = 0.5 * Math.sin(2 * Math.PI * 60 * t);
    }
    const { loud, bass } = beatFeatures([samples], rate, beatMs);
    expect(loud[0]).toBe(0);
    expect(loud[1]).toBeGreaterThan(0.9);
    expect(bass[2]).toBeGreaterThan(bass[1] + 0.3);
  });
});

describe("energyBetween", () => {
  it("averages the beats starting inside the window", () => {
    const beatMs = [0, 500, 1000, 1500];
    expect(energyBetween(beatMs, [0.2, 0.4, 0.6, 0.8], 400, 1600)).toBeCloseTo(0.6);
    expect(energyBetween(beatMs, [0.2, 0.4, 0.6, 0.8], 2000, 3000)).toBeNull();
  });
});
