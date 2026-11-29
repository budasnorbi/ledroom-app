import { Injectable, Logger } from "@nestjs/common";
import fs from "fs";
import path from "path";
import { analysisDir } from "./data-dir";

/** AudioMuse-AI's six CLAP labels (`score.other_features`). */
export const SONG_FEATURES = [
  "danceable",
  "aggressive",
  "happy",
  "party",
  "relaxed",
  "sad"
] as const;
export type SongFeature = (typeof SONG_FEATURES)[number];

/**
 * A song's character from an AudioMuse-AI export. Every rank is the song's
 * percentile in the exported library (0 = lowest, 1 = highest): raw values sit
 * close together on an EDM library, ranks tell songs apart.
 */
export interface SongAnalysis {
  tempo: number | null;
  key: string | null;
  scale: string | null;
  moods: string[];
  energyRank: number;
  featureRanks: Record<SongFeature, number>;
}

interface ScoreRow {
  title: string;
  durationS: number;
  tempo: number | null;
  key: string | null;
  scale: string | null;
  moods: string[];
  energy: number;
  features: Record<SongFeature, number>;
}

/** Songs whose lengths differ more than this (s) are different versions (radio edit / extended). */
const MAX_DURATION_DIFF_S = 3;

/** Text compared without case, accents and punctuation. */
const normalize = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Minimal CSV parser (quoted fields, doubled quotes, newlines in quotes). */
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) rows.push([...row, field]);
  const [head = [], ...data] = rows;
  return data
    .filter((r) => r.length > 1)
    .map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

/** "name:0.6,other:0.5" → { name: 0.6, other: 0.5 } */
const parsePairs = (s: string): Map<string, number> =>
  new Map(
    s
      .split(",")
      .map((kv) => kv.split(":"))
      .filter(([k, v]) => k && v !== undefined)
      // a value that is no number counts as 0 (NaN would break the ranking's sort)
      .map(([k, v]) => [k.trim(), Number(v) || 0] as const)
  );

/** Percentile of every value among `values` (ties share the lowest rank). */
function ranks(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const last = Math.max(1, sorted.length - 1);
  // first index of each value (a map, not indexOf: a library has thousands of songs)
  const first = new Map<number, number>();
  sorted.forEach((v, i) => {
    if (!first.has(v)) first.set(v, i);
  });
  return values.map((v) => first.get(v)! / last);
}

/**
 * Song character from an AudioMuse-AI `score` table export (CSV with header,
 * `\copy (SELECT * FROM score) TO 'score.csv' CSV HEADER`). Read from
 * `analysis-import/score.csv` in the working directory, or LEDROOM_SCORE_CSV.
 * Songs are matched by title and length (AudioMuse sees the files through a
 * media server, so paths differ).
 */
@Injectable()
export class SongAnalysisService {
  private readonly logger = new Logger(SongAnalysisService.name);
  private readonly csvPath = process.env.LEDROOM_SCORE_CSV ?? path.join(analysisDir(), "score.csv");
  private loaded: { mtimeMs: number; byTitle: Map<string, (ScoreRow & SongAnalysis)[]> } | null =
    null;

  /** The song's analysis, or null when there is no export or no match. */
  find(title: string, lengthS: number): SongAnalysis | null {
    const library = this.load();
    if (!library) return null;
    const candidates = (library.get(normalize(title)) ?? [])
      .filter((r) => Math.abs(r.durationS - lengthS) <= MAX_DURATION_DIFF_S)
      .sort((a, b) => Math.abs(a.durationS - lengthS) - Math.abs(b.durationS - lengthS));
    const match = candidates[0];
    if (!match) return null;
    const { tempo, key, scale, moods, energyRank, featureRanks } = match;
    return { tempo, key, scale, moods, energyRank, featureRanks };
  }

  /** The export by normalized title, re-read when the file changes. */
  private load(): Map<string, (ScoreRow & SongAnalysis)[]> | null {
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(this.csvPath).mtimeMs;
    } catch {
      return null;
    }
    if (this.loaded?.mtimeMs === mtimeMs) return this.loaded.byTitle;

    const rows: ScoreRow[] = parseCsv(fs.readFileSync(this.csvPath, "utf8")).map((r) => {
      const features = parsePairs(r.other_features ?? "");
      const num = (s: string | undefined) => (s && !isNaN(Number(s)) ? Number(s) : null);
      return {
        title: r.title ?? "",
        durationS: Number(r.duration),
        tempo: num(r.tempo),
        key: r.key || null,
        scale: r.scale || null,
        moods: [...parsePairs(r.mood_vector ?? "").keys()],
        energy: Number(r.energy) || 0,
        features: Object.fromEntries(SONG_FEATURES.map((f) => [f, features.get(f) ?? 0])) as Record<
          SongFeature,
          number
        >
      };
    });
    const energyRanks = ranks(rows.map((r) => r.energy));
    const featureRanks = Object.fromEntries(
      SONG_FEATURES.map((f) => [f, ranks(rows.map((r) => r.features[f]))])
    ) as Record<SongFeature, number[]>;

    const byTitle = new Map<string, (ScoreRow & SongAnalysis)[]>();
    rows.forEach((row, i) => {
      const entry = {
        ...row,
        energyRank: energyRanks[i],
        featureRanks: Object.fromEntries(
          SONG_FEATURES.map((f) => [f, featureRanks[f][i]])
        ) as Record<SongFeature, number>
      };
      const key = normalize(row.title);
      byTitle.set(key, [...(byTitle.get(key) ?? []), entry]);
    });
    this.logger.log(`AudioMuse export: ${rows.length} songs from ${this.csvPath}`);
    this.loaded = { mtimeMs, byTitle };
    return byTitle;
  }
}
