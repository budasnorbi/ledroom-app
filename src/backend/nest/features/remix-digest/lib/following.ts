import type { DigestConfig, FeedGroup, FeedItem } from "../digest.schemas";
import { evaluateCandidate, type RawTrack } from "./candidate";
import { groupBySong } from "./grouping";
import { toFeedItem } from "./playlist";

export interface StreamPost {
  track: RawTrack;
  postedAt: Date;
}

/**
 * The Following tab's list: posts from followed people that pass the feed's filters (remix type,
 * blocklist, length, plays, free download), minus the user's own likes, reposts and uploads.
 * Grouped by song; songs by newest post, versions most played first.
 */
export function selectFollowing(
  posts: StreamPost[],
  own: { meId: string; likedOrReposted: Set<string> },
  s: DigestConfig,
  now: Date
): { groups: FeedGroup[]; hiddenOwn: number } {
  let hiddenOwn = 0;
  const kept: { item: FeedItem; postedAt: number }[] = [];
  for (const { track, postedAt } of posts) {
    if (own.likedOrReposted.has(track.id) || track.uploaderId === own.meId) {
      hiddenOwn++;
      continue;
    }
    // "genre" context: no seed song to match, only the feed's general filters.
    if (!evaluateCandidate(track, { kind: "genre", artist: null, title: null }, s, now).ok)
      continue;
    kept.push({ item: toFeedItem({ track, score: 0 }, s, now), postedAt: postedAt.getTime() });
  }
  const posted = new Map(kept.map((k) => [k.item.id, k.postedAt]));
  const newestPost = (g: FeedGroup) => Math.max(...g.items.map((i) => posted.get(i.id) ?? 0));
  const groups = groupBySong(
    kept.map(({ item }) => ({ ...item, seed: null, item })),
    s.remixKeywords
  )
    .map((g) => ({
      key: g.key,
      label: g.label,
      items: g.items.map((i) => i.item).sort((a, b) => b.plays - a.plays)
    }))
    .sort((a, b) => newestPost(b) - newestPost(a));
  return { groups, hiddenOwn };
}
