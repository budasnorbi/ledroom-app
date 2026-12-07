import { describe, expect, it } from "vitest";
import { melodyNotes } from "@renderer/utils/melody-notes";
import type { StemEnvelopes } from "@renderer/utils/song-structure";

const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");
const env = (level: number[]): StemEnvelopes => ({
  fps: 100,
  floorDb: -60,
  stems: { other: { level: b64(level) } }
});

describe("melodyNotes", () => {
  it("is empty without the stem or a too short envelope", () => {
    expect(melodyNotes({ fps: 100, floorDb: -60, stems: {} }, "other")).toEqual([]);
    expect(melodyNotes(env([0, 200, 0]), "other")).toEqual([]);
  });

  it("finds a note where the level rises sharply and loudly", () => {
    // rise at frame 4 -> onset reported at frame 2 (where the window began)
    const notes = melodyNotes(env([0, 0, 0, 0, 255, 255, 255, 255]), "other");
    expect(notes).toEqual([20]);
  });

  it("ignores rises too quiet against the song's loud level", () => {
    // loud (95th pct) = 255; min level = 255 - 24 dB * (255/60) = 153: a rise to 100 is ignored
    const notes = melodyNotes(
      env([255, 255, 255, 255, 0, 0, 0, 0, 100, 100, 100, 100]),
      "other"
    );
    expect(notes).toEqual([]);
  });

  it("merges rises closer than 90 ms into one note", () => {
    // two rises 5 frames (50 ms) apart: only the first counts
    const notes = melodyNotes(env([0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255]), "other");
    expect(notes).toEqual([20]);
  });

  it("keeps notes at least 90 ms apart", () => {
    // second rise at frame 14: 10 frames after frame 4 -> a second note
    const notes = melodyNotes(env([0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255]), "other");
    expect(notes).toEqual([20, 120]);
  });
});
