import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, expect, it } from "vitest";
import { writeReport } from "../../tools/show-gen/report.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-report-test-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const fine = {
  offBeatLooks: 0,
  musicChangesMissed: 0,
  lightShifted: 0,
  dimDrops: 0,
  stillStretches: 0,
  hitFit: null as number | null
};
const show = (title: string, over: Partial<typeof fine>, findings: string[] = []) => ({
  songId: title,
  title,
  by: "Generated 2026-12-24",
  summary: { ...fine, ...over },
  findings
});

it("lists the weakest show first, a look repeated over the song counted once", () => {
  const off = (bars: string) =>
    `between beats: bars ${bars} L0 "Drop: Rush" peaks off the kick on 4 of 4 beats`;
  const file = path.join(dir, "report.md");
  const printed: string[] = [];
  writeReport(
    [
      show("Clean", {}),
      show("Repeats", { offBeatLooks: 2 }, [off("1-2"), off("5-6")]),
      show("Dim", { dimDrops: 1, hitFit: 0.1 }, ["energy: drop"]),
      { songId: "7", by: "Made by the DJ", problem: "no analysis on this computer" }
    ],
    file,
    (line: string) => printed.push(line)
  );
  expect(printed[0]).toBe("3 shows checked, 1 without a finding, 1 not checked");
  expect(printed[1]).toContain("5  Dim (Dim): 1x drop not brighter than its build");
  expect(printed[2]).toContain("3  Repeats (Repeats): 1x look off the beat");
  expect(printed).toHaveLength(4);
  const text = fs.readFileSync(file, "utf8");
  expect(text.indexOf("Dim")).toBeLessThan(text.indexOf("Repeats"));
  expect(text).toContain("- 7 (7): no analysis on this computer");
});
