import type { EditStats, Region as LedRegion } from "@backend/nest/features/led/led.types";
import type { SectionKind, SongStructure } from "./song-structure";

/**
 * What the user's edits say about effects, per section kind (calm, build, drop):
 * liked = chosen by the user at least LIKE_MIN times and more often than
 * replaced; disliked = replaced at least DISLIKE_MIN times and at least twice as
 * often as kept or chosen. The generator weights its looks with it and the AI
 * gets it as a hint.
 */
export type LearnedTaste = Record<SectionKind, { liked: string[]; disliked: string[] }>;

export const LIKE_MIN = 2;
export const DISLIKE_MIN = 3;
const KINDS: SectionKind[] = ["calm", "build", "drop"];

export function learnedTaste(stats: EditStats | null | undefined): LearnedTaste {
  const out = {} as LearnedTaste;
  for (const kind of KINDS) {
    const kept = stats?.kept[kind] ?? {};
    const replaced = stats?.replaced[kind] ?? {};
    const chosen = stats?.chosen[kind] ?? {};
    const names = new Set([...Object.keys(kept), ...Object.keys(replaced), ...Object.keys(chosen)]);
    const liked: string[] = [];
    const disliked: string[] = [];
    for (const name of names) {
      const k = kept[name] ?? 0;
      const r = replaced[name] ?? 0;
      const c = chosen[name] ?? 0;
      if (c >= LIKE_MIN && c > r) liked.push(name);
      else if (r >= DISLIKE_MIN && r >= 2 * (k + c)) disliked.push(name);
    }
    out[kind] = { liked: liked.sort(), disliked: disliked.sort() };
  }
  return out;
}

/** The music under a region: the section kind of most of its beats (null: no beats under it). */
export function regionKind(
  region: Pick<LedRegion, "startMs" | "endMs">,
  structure: Pick<SongStructure, "kind">,
  beatMs: number[]
): SectionKind | null {
  const counts = new Map<SectionKind, number>();
  beatMs.forEach((t, i) => {
    if (t < region.startMs || t >= region.endMs || i >= structure.kind.length) return;
    counts.set(structure.kind[i], (counts.get(structure.kind[i]) ?? 0) + 1);
  });
  const top = [...counts].sort((a, b) => b[1] - a[1])[0];
  return top ? top[0] : null;
}
