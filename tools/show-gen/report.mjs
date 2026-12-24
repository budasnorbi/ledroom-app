// The show report (run.mjs --report): scores the timing checks of light.ts, weakest show first.
import fs from "fs";

/** How much each finding of the timing check counts, and how it reads. */
const COUNTS = [
  ["dimDrops", 3, "drop not brighter than its build"],
  ["offBeatLooks", 3, "look off the beat"],
  ["stillStretches", 2, "over 16 bars without a change"],
  ["musicChangesMissed", 1, "music change without a light change"],
  // half: the check itself can be a beat or two off
  ["lightShifted", 0.5, "light change early or late"]
];
/** Below this the beat looks hardly follow the kick (hitFit, 1 = exactly). */
const LOOSE_FIT = 0.3;

export function score(summary) {
  const loose = summary.hitFit !== null && summary.hitFit < LOOSE_FIT;
  return COUNTS.reduce((sum, [key, weight]) => sum + weight * summary[key], loose ? 2 : 0);
}

const faults = (summary) =>
  [
    ...COUNTS.filter(([key]) => summary[key]).map(([key, , text]) => `${summary[key]}x ${text}`),
    ...(summary.hitFit !== null && summary.hitFit < LOOSE_FIT
      ? [`beat looks follow the kick loosely (${summary.hitFit})`]
      : [])
  ].join(", ") || "nothing found";

/** A look that comes back all over the song is one fault, not one per region. */
const distinctLooks = (findings) =>
  new Set(findings.map((f) => f.match(/"([^"]+)" peaks off the kick/)?.[1]).filter(Boolean)).size;

/** Writes every show, weakest first, with its findings to `file`; prints the weakest. */
export function writeReport(results, file, print = console.log) {
  const checked = results
    .filter((r) => r.summary)
    .map((r) => ({ ...r, summary: { ...r.summary, offBeatLooks: distinctLooks(r.findings) } }))
    .map((r) => ({ ...r, score: score(r.summary) }))
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  const rest = results.filter((r) => !r.summary);
  const clean = checked.filter((r) => !r.score).length;
  const head = `${checked.length} shows checked, ${clean} without a finding, ${rest.length} not checked`;
  const out = [`# Show report`, "", `${head}. Weakest first; a higher score is worse.`];
  checked.forEach((r, i) => {
    out.push("", `## ${i + 1}. ${r.title} (${r.songId}): ${r.score}`, "");
    out.push(`${r.by}. ${faults(r.summary)}.`);
    if (r.findings.length) out.push("", ...r.findings.map((f) => `- ${f}`));
  });
  if (rest.length) out.push("", "## Not checked", "");
  for (const r of rest) out.push(`- ${r.title ?? r.songId} (${r.songId}): ${r.problem}`);
  fs.writeFileSync(file, `${out.join("\n")}\n`);

  print(head);
  for (const r of checked.slice(0, 15).filter((s) => s.score))
    print(`${String(r.score).padStart(5)}  ${r.title} (${r.songId}): ${faults(r.summary)}`);
  print(`Every finding: ${file}`);
}
