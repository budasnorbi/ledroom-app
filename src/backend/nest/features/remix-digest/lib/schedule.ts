/** Base days between searches of one seed, per source. */
const BASE_DAYS: Record<string, number> = {
  apple: 14,
  lastfm: 14,
  beatport: 14,
  liked: 7,
  manual: 7,
  similar: 30,
  billboard: 50,
  genre: 3
};

export const BUCKETS = {
  chart: ["apple", "lastfm", "beatport"],
  liked: ["liked", "similar", "manual"],
  historic: ["billboard"],
  genre: ["genre"]
} as const;

export type Bucket = keyof typeof BUCKETS;

/** Seeds that keep finding nothing, or collect mostly skips, get searched less often. */
export function nextIntervalDays(
  source: string,
  emptyStreak: number,
  likes: number,
  skips: number
): number {
  const base = BASE_DAYS[source] ?? 30;
  let days = base * (1 + Math.min(emptyStreak, 5));
  if (skips >= likes + 3) days *= 3;
  return Math.min(days, 180);
}
