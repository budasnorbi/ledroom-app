import { cleanTitle, escapeRegex, normalize, parseOriginal } from "./text";

/** Promo noise that is not part of the song name. */
const NOISE_RE = /\b(free (download|dl)|free|out now|premiere|preview|clip|teaser|dl)\b/g;

/**
 * Song name a remix title refers to, normalized for comparison:
 * "Artist - Song (X Remix) [FREE DL]" -> "song", "Song X Bootleg" -> "song x".
 * Bare remix keywords are stripped from the end; remixer names outside brackets stay.
 */
export function songTitleKey(title: string, remixKeywords: string[]): string {
  const kw = remixKeywords
    .map((k) => normalize(k))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  const kwRe = kw.length ? new RegExp(`(\\s|^)(${kw.map(escapeRegex).join("|")})$`) : null;
  const endsWithKeyword = (s: string) => !!kwRe && kwRe.test(normalize(s));

  // "Artist - Song - X Remix": drop dash parts that only name the remix, keep the last real one.
  const parts = title.split(/\s+[-–—|]\s+/).filter((p) => cleanTitle(p));
  const song =
    parts.length > 1
      ? (parts
          .slice(1)
          .filter((p) => !endsWithKeyword(cleanTitle(p)))
          .pop() ?? parts[1])
      : title;

  let key = normalize(cleanTitle(song)).replace(NOISE_RE, " ").replace(/\s+/g, " ").trim();
  if (kwRe) {
    let prev = "";
    while (key && key !== prev) {
      prev = key;
      key = key.replace(kwRe, "").trim();
    }
  }
  return key;
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const t = s.replace(/\s/g, "");
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

/** Sørensen–Dice similarity of character bigrams, 0..1. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const A = bigrams(a);
  const B = bigrams(b);
  let total = 0;
  let common = 0;
  for (const n of A.values()) total += n;
  for (const [g, n] of B) {
    total += n;
    common += Math.min(n, A.get(g) ?? 0);
  }
  return total ? (2 * common) / total : 0;
}

export interface Groupable {
  id: string;
  title: string;
  score: number;
  /** Set when the track was found through a song seed. */
  seed: { key: string; title: string; label: string } | null;
}

export interface Group<T> {
  key: string;
  label: string;
  items: T[];
}

/**
 * Groups tracks of the same song. Tracks found through a song seed group by that seed, so two
 * different songs with the same name (by different artists) stay apart. Other tracks join the
 * group whose song name matches theirs exactly or nearly (typos, small spelling differences).
 */
export function groupBySong<T extends Groupable>(
  items: T[],
  remixKeywords: string[],
  threshold = 0.9
): Group<T>[] {
  // Each item gets a group id; seeded ones by seed, the rest by song name.
  const nameOf = new Map<string, string>(); // group id -> song name used for matching
  const groupOf = items.map((item) => {
    if (item.seed) {
      const id = `seed:${item.seed.key}`;
      if (!nameOf.has(id)) nameOf.set(id, normalize(cleanTitle(item.seed.title)));
      return id;
    }
    const name = songTitleKey(item.title, remixKeywords);
    if (!name) return `id:${item.id}`;
    const id = `name:${name}`;
    nameOf.set(id, name);
    return id;
  });

  // Merge name groups into a seed group (or another name group) with the same or a near-identical name.
  const target = new Map<string, string>();
  const anchors = [...nameOf.entries()].sort(
    ([a], [b]) => (a.startsWith("seed:") ? 0 : 1) - (b.startsWith("seed:") ? 0 : 1)
  );
  for (const [id, name] of anchors) {
    if (id.startsWith("seed:")) continue;
    const match = anchors.find(
      ([other, otherName]) =>
        other !== id &&
        (otherName === name ||
          (name.length >= 6 &&
            otherName.length >= 6 &&
            similarity(name, otherName) >= threshold)) &&
        (other.startsWith("seed:") || other < id)
    );
    if (match) target.set(id, match[0]);
  }
  const resolve = (id: string): string => {
    let cur = id;
    while (target.has(cur)) cur = target.get(cur)!;
    return cur;
  };

  const groups = new Map<string, T[]>();
  items.forEach((item, i) => {
    const id = resolve(groupOf[i]);
    const list = groups.get(id);
    if (list) list.push(item);
    else groups.set(id, [item]);
  });

  return [...groups.entries()]
    .map(([key, members]) => {
      members.sort((a, b) => b.score - a.score);
      const top = members[0];
      const seeded = members.find((m) => m.seed);
      const orig = members.map((m) => parseOriginal(m.title)).find(Boolean);
      const label =
        seeded?.seed?.label ??
        (orig ? `${orig.artist} - ${orig.title}` : cleanTitle(top.title) || top.title);
      return { key, label, items: members };
    })
    .sort((a, b) => b.items[0].score - a.items[0].score);
}
