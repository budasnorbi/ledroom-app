/**
 * Scores the song structure detection against the sections marked by hand in
 * the app (marking mode): reruns the detection on each marked song's saved audio
 * levels, with its stems when it has them, and prints a score per song and in
 * total. Run: pnpm score:sections [--mix] [--verbose]
 *   --mix      detect without stems (as with the Stems switch off)
 *   --verbose  also print the marked and detected sections per song
 */
import fs from "fs";
import path from "path";
// plain Node runs this file (type stripping): imports name their .ts files, types are `import type`
import {
  describeScore,
  labelsFromMarks,
  labelsFromStructure,
  marksFromLabels,
  scoreSong,
  sumScores,
  type SectionMark,
  type SongScore
} from "../src/frontend/utils/section-score.ts";
import {
  detectStructure,
  stemBeats,
  type StemEnvelopes
} from "../src/frontend/utils/song-structure.ts";

interface MarksFile {
  songId: string;
  title: string;
  marks: SectionMark[];
  features?: { beatMs: number[]; loud: number[]; bass: number[]; firstBar: number };
}

const root = path.join(process.cwd(), "analysis-import");
const marksDir = process.env.LEDROOM_MARKS_DIR ?? path.join(root, "marks");
const stemsDir = process.env.LEDROOM_STEMS_DIR ?? path.join(root, "stems");
const useStems = !process.argv.includes("--mix");
const verbose = process.argv.includes("--verbose");

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
};

const sections = (marks: SectionMark[]) => marks.map((m) => `${m.beat}:${m.kind}`).join(" ");

const files = fs.existsSync(marksDir)
  ? fs.readdirSync(marksDir).filter((f) => f.endsWith(".json"))
  : [];
const scores: SongScore[] = [];
for (const file of files) {
  const song = readJson<MarksFile>(path.join(marksDir, file));
  if (!song?.marks.length) continue;
  if (!song.features) {
    console.log(`${song.title}: no audio levels saved (change a mark in the app once more)`);
    continue;
  }
  const { beatMs, loud, bass, firstBar } = song.features;
  const stems = useStems
    ? readJson<StemEnvelopes>(path.join(stemsDir, `${song.songId}.json`))
    : null;
  const structure = detectStructure(
    { loud, bass },
    firstBar,
    stems ? stemBeats(stems, beatMs) : null
  );
  const detected = labelsFromStructure(structure);
  const score = scoreSong(labelsFromMarks(song.marks, detected.length), detected);
  scores.push(score);
  console.log(`\n${song.title}${stems ? "" : " (mix)"}`);
  for (const line of describeScore(score)) console.log(`  ${line}`);
  if (verbose) {
    console.log(`  marked:   ${sections(song.marks)}`);
    console.log(`  detected: ${sections(marksFromLabels(detected))}`);
  }
}

if (!scores.length) {
  console.log(`No marked songs in ${marksDir}. Mark some in the app (Mark switch).`);
} else {
  console.log(`\nAll ${scores.length} songs${useStems ? "" : " (mix)"}`);
  for (const line of describeScore(sumScores(scores))) console.log(`  ${line}`);
}
