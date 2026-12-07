import type { DigestConfig } from "../digest.schemas";
import { detectDownload, type DownloadInfo } from "./download";
import { cleanTitle, normalize, phraseRegex, primaryArtist } from "./text";

export const DAY_MS = 86_400_000;

/** SoundCloud track reduced to the fields the pipeline uses. */
export interface RawTrack {
  id: string;
  title: string;
  uploader: string;
  uploaderId: string;
  permalinkUrl: string;
  artworkUrl: string | null;
  description: string | null;
  genre: string | null;
  tags: string;
  durationMs: number;
  uploadedAt: Date;
  plays: number;
  likes: number;
  reposts: number;
  comments: number;
  downloadable: boolean;
  purchaseUrl: string | null;
}

export interface SeedContext {
  kind: "song" | "genre";
  artist: string | null;
  title: string | null;
}

export type Evaluation =
  | { ok: true; type: string; remixer: string | null; download: DownloadInfo }
  | { ok: false; reason: string };

/** Most specific first: "Bootleg Mix" is a bootleg, "X Remix" is a remix. */
const TYPE_PRIORITY = [
  "mashup",
  "bootleg",
  "flip",
  "vip",
  "rework",
  "refix",
  "edit",
  "blend",
  "remix",
  "mix"
];

function canonicalType(keyword: string): string {
  const k = keyword.toLowerCase().replace(/[\s-]+/g, "");
  if (k === "mashup") return "mashup";
  if (k === "mix") return "remix";
  return k;
}

export function detectType(
  title: string,
  keywords: string[],
  notRemixPhrases: string[]
): string | null {
  let t = title;
  for (const p of notRemixPhrases) t = t.replace(phraseRegex(p, "gi"), " ");
  const found = keywords
    .filter((k) => phraseRegex(k).test(t))
    .map((k) => k.toLowerCase().replace(/[\s-]+/g, ""));
  if (found.length === 0) return null;
  found.sort((a, b) => rank(a) - rank(b));
  return canonicalType(found[0]);
}

function rank(k: string): number {
  const i = TYPE_PRIORITY.indexOf(k);
  return i === -1 ? TYPE_PRIORITY.length : i;
}

const REMIXER_RE =
  /[([]\s*([^()[\]]+?)\s+(remix|bootleg|edit|flip|rework|refix|vip|mashup|mash-up|blend|mix)\s*[)\]]/i;
const NOT_A_REMIXER = new Set([
  "original",
  "extended",
  "radio",
  "club",
  "dub",
  "free dl",
  "free download",
  "my",
  "the"
]);

export function parseRemixer(title: string): string | null {
  const m = title.match(REMIXER_RE);
  if (!m) return null;
  const name = m[1].replace(/['’]s$/i, "").trim();
  if (!name || NOT_A_REMIXER.has(name.toLowerCase())) return null;
  return name;
}

/**
 * For song seeds: the result title must contain the seed title as a phrase.
 * Short titles ("Like Me") must also mention the original artist, otherwise
 * "Freak Like Me" would count as a remix of Future's "Like Me".
 */
export function matchesSeed(
  track: Pick<RawTrack, "title" | "uploader">,
  seed: SeedContext
): boolean {
  if (seed.kind !== "song" || !seed.title) return true;
  const phrase = normalize(cleanTitle(seed.title));
  if (!phrase) return true;
  const title = ` ${normalize(track.title)} `;
  if (!title.includes(` ${phrase} `)) return false;
  if (phrase.split(" ").length > 2 || !seed.artist) return true;
  const artist = normalize(primaryArtist(seed.artist));
  return !artist || ` ${normalize(`${track.title} ${track.uploader}`)} `.includes(` ${artist} `);
}

export function evaluateCandidate(
  t: RawTrack,
  seed: SeedContext,
  s: DigestConfig,
  now: Date
): Evaluation {
  const type = detectType(t.title, s.remixKeywords, s.notRemixPhrases);
  if (!type) return { ok: false, reason: "no remix keyword" };

  const blockText = `${t.title} ${t.tags}`;
  const blocked = s.blocklist.find((b) => phraseRegex(b).test(blockText));
  if (blocked) return { ok: false, reason: `blocklist: ${blocked}` };

  const sec = t.durationMs / 1000;
  if (sec < s.minDurationSec || sec > s.maxDurationSec) return { ok: false, reason: "duration" };

  if (!matchesSeed(t, seed)) return { ok: false, reason: "does not match seed" };

  const ageDays = (now.getTime() - t.uploadedAt.getTime()) / DAY_MS;
  if (ageDays > s.graceDays && t.plays <= s.minPlays) return { ok: false, reason: "too few plays" };

  const download = detectDownload(t, s);
  if (!download) return { ok: false, reason: "not downloadable" };

  return { ok: true, type, remixer: parseRemixer(t.title), download };
}
