import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** The marks files on disk: saved, read back, broken files ignored, the last mark removed deletes the file. */
describe("SongMarksService", () => {
  let dir: string;
  let service: import("@backend/nest/features/song-analysis/song-marks.service").SongMarksService;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-marks-"));
    process.env.LEDROOM_MARKS_DIR = dir;
    const { SongMarksService } = await import(
      "@backend/nest/features/song-analysis/song-marks.service"
    );
    service = new SongMarksService();
  });
  afterAll(() => {
    delete process.env.LEDROOM_MARKS_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const marks = {
    songId: "42",
    title: "Song",
    marks: [
      { beat: 64, kind: "drop" as const },
      { beat: 32, kind: "build" as const }
    ],
    features: { beatMs: [0, 500], loud: [0.1, 0.9], bass: [0.2, 0.8], firstBar: 0 }
  };

  it("saves marks sorted by beat and reads them back", () => {
    service.save(marks);
    const read = service.find("42")!;
    expect(read.marks.map((m) => m.beat)).toEqual([32, 64]);
    expect(read.features).toEqual(marks.features);
  });

  it("returns null for unknown songs, bad ids and broken files", () => {
    expect(service.find("7")).toBeNull();
    expect(service.find("../42")).toBeNull();
    fs.writeFileSync(path.join(dir, "8.json"), "{not json");
    expect(service.find("8")).toBeNull();
    fs.writeFileSync(
      path.join(dir, "9.json"),
      JSON.stringify({ songId: "9", marks: [{ beat: -1 }] })
    );
    expect(service.find("9")).toBeNull();
  });

  it("refuses bad ids and deletes the file when no marks are left", () => {
    expect(() => service.save({ ...marks, songId: "../x" })).toThrow();
    service.save({ ...marks, marks: [] });
    expect(fs.existsSync(path.join(dir, "42.json"))).toBe(false);
  });
});

/** tools/section-score.ts (pnpm score:sections) on a marked song with saved audio levels. */
describe("section score script", () => {
  it("reruns the detection and prints the score per song and in total", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-score-"));
    try {
      // 128 beats: quiet intro, loud drop from beat 64 (bass in), quiet outro from 112
      const beats = 128;
      const level = (b: number) => (b >= 64 && b < 112 ? 0.95 : 0.2);
      const features = {
        beatMs: Array.from({ length: beats }, (_, i) => i * 469),
        loud: Array.from({ length: beats }, (_, b) => level(b)),
        bass: Array.from({ length: beats }, (_, b) => level(b)),
        firstBar: 0
      };
      fs.writeFileSync(
        path.join(dir, "5.json"),
        JSON.stringify({
          songId: "5",
          title: "Test song",
          marks: [
            { beat: 32, kind: "build" },
            { beat: 64, kind: "drop" },
            { beat: 112, kind: "outro" }
          ],
          features
        })
      );
      const out = execFileSync(
        process.execPath,
        [
          "--experimental-strip-types",
          "--no-warnings",
          "tools/section-score.ts",
          "--mix",
          "--verbose"
        ],
        { env: { ...process.env, LEDROOM_MARKS_DIR: dir }, encoding: "utf8" }
      );
      expect(out).toContain("Test song (mix)");
      expect(out).toMatch(/Drops 1\/1 found, 0 fake · start on beat 1\/1/);
      expect(out).toContain("marked:   32:build 64:drop 112:outro");
      expect(out).toContain("All 1 songs (mix)");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
