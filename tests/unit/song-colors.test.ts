import type { SongAnalysis } from "@backend/nest/features/song-analysis/song-analysis.service";
import { songColors } from "@render/utils/song-colors";
import { describe, expect, it } from "vitest";

const analysis = (aggressive: number, happy: number): SongAnalysis => ({
  tempo: 128,
  key: "A",
  scale: "minor",
  moods: [],
  energyRank: 0.8,
  featureRanks: { danceable: 0.5, aggressive, happy, party: happy, relaxed: 0.2, sad: 0.2 }
});

describe("songColors", () => {
  it("uses reds for hard songs and blues for calm ones", () => {
    const [hard] = songColors(analysis(0.95, 0.05), () => 0);
    expect(hard[0]).toBe(255);
    const calm: SongAnalysis = {
      ...analysis(0.1, 0.1),
      energyRank: 0.1,
      featureRanks: { ...analysis(0.1, 0.1).featureRanks, relaxed: 0.9, sad: 0.9 }
    };
    const [blue] = songColors(calm, () => 0);
    expect(blue[2]).toBe(255);
    expect(blue[0]).toBeLessThan(200);
  });
});
