import {
  describeScore,
  labelsFromMarks,
  labelsFromStructure,
  marksFromLabels,
  MarkKind,
  scoreSong,
  SectionMark,
  sumScores
} from "@render/utils/section-score";
import type { SectionKind } from "@render/utils/song-structure";
import { describe, expect, it } from "vitest";

/** Labels from runs, e.g. run(["intro", 16], ["drop", 32]). */
const run = (...parts: [MarkKind, number][]): MarkKind[] =>
  parts.flatMap(([kind, n]) => new Array<MarkKind>(n).fill(kind));

/** A detected structure from runs of kinds (gap beats as "gap"). */
const structure = (...parts: [SectionKind | "gap", number][]) => {
  const kind: SectionKind[] = [];
  const gap: boolean[] = [];
  for (const [k, n] of parts)
    for (let i = 0; i < n; i++) {
      kind.push(k === "gap" ? "drop" : k);
      gap.push(k === "gap");
    }
  return { kind, gap };
};

describe("labels", () => {
  it("fills each mark up to the next one, intro before the first", () => {
    const marks: SectionMark[] = [
      { beat: 4, kind: "build" },
      { beat: 8, kind: "drop" }
    ];
    expect(labelsFromMarks(marks, 10)).toEqual(run(["intro", 4], ["build", 4], ["drop", 2]));
  });

  it("reads the detection as intro, build, drop, break and outro", () => {
    const s = structure(
      ["calm", 8],
      ["build", 4],
      ["drop", 4],
      ["gap", 2],
      ["drop", 2],
      ["calm", 4]
    );
    expect(labelsFromStructure(s)).toEqual(
      run(["intro", 8], ["build", 4], ["drop", 4], ["break", 2], ["drop", 2], ["outro", 4])
    );
  });

  it("keeps calm parts between drops as calm", () => {
    const s = structure(["drop", 4], ["calm", 4], ["drop", 4]);
    expect(labelsFromStructure(s)).toEqual(run(["drop", 4], ["calm", 4], ["drop", 4]));
  });

  it("turns labels back into marks", () => {
    const labels = run(["intro", 4], ["build", 4], ["drop", 4]);
    expect(marksFromLabels(labels)).toEqual([
      { beat: 4, kind: "build" },
      { beat: 8, kind: "drop" }
    ]);
    expect(labelsFromMarks(marksFromLabels(labels), labels.length)).toEqual(labels);
  });
});

describe("scoreSong", () => {
  const truth = run(["intro", 32], ["build", 16], ["drop", 64], ["calm", 32], ["outro", 16]);

  it("is perfect on a perfect detection", () => {
    const s = scoreSong(truth, truth);
    expect(s.agree).toBe(s.beats);
    expect(s.kinds.drop).toMatchObject({ marked: 1, found: 1, fake: 0, startOnBeat: 1 });
    expect(s.kinds.build).toMatchObject({ marked: 1, found: 1, startOnBeat: 1 });
    expect(s.introEndError).toBe(0);
    expect(s.outroStartError).toBe(0);
  });

  it("measures a drop found a bar late", () => {
    const late = run(["intro", 32], ["build", 20], ["drop", 60], ["calm", 32], ["outro", 16]);
    const s = scoreSong(truth, late);
    expect(s.kinds.drop).toMatchObject({ found: 1, startOnBeat: 0, startOnBar: 1 });
    expect(s.kinds.drop.startErrors).toEqual([4]);
    expect(s.kinds.drop.endErrors).toEqual([0]);
  });

  it("counts a missed drop and a fake one", () => {
    const wrong = run(["intro", 32], ["build", 16], ["calm", 64], ["drop", 32], ["outro", 16]);
    const s = scoreSong(truth, wrong);
    expect(s.kinds.drop).toMatchObject({ marked: 1, found: 0, fake: 1 });
  });

  it("needs half the marked drop covered to count it as found", () => {
    const small = run(["intro", 32], ["build", 16], ["drop", 16], ["calm", 80], ["outro", 16]);
    expect(scoreSong(truth, small).kinds.drop).toMatchObject({ found: 0, fake: 0 });
  });

  it("scores breaks inside a drop, and the drop stays one drop", () => {
    const withBreak = run(["build", 8], ["drop", 16], ["break", 4], ["drop", 16]);
    const s = scoreSong(withBreak, run(["build", 8], ["drop", 36]));
    expect(s.kinds.drop).toMatchObject({ marked: 1, found: 1 });
    expect(s.kinds.break).toMatchObject({ marked: 1, found: 0 });
  });

  it("sums songs and describes the result", () => {
    const total = sumScores([scoreSong(truth, truth), scoreSong(truth, truth)]);
    expect(total.kinds.drop).toMatchObject({ marked: 2, found: 2 });
    const text = describeScore(total);
    expect(text[0]).toBe("Beats labelled right: 100%");
    expect(text).toContain(
      "Drops 2/2 found, 0 fake · start on beat 2/2, on bar 2/2 · end on bar 2/2"
    );
  });
});
