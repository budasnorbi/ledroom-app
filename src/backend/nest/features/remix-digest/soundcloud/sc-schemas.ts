import { z } from "zod";
import type { RawTrack } from "../lib/candidate";

export const scTrackSchema = z
  .object({
    id: z.number(),
    kind: z.string().optional(),
    title: z.string(),
    permalink_url: z.string(),
    artwork_url: z.string().nullish(),
    description: z.string().nullish(),
    genre: z.string().nullish(),
    tag_list: z.string().nullish(),
    duration: z.number(),
    full_duration: z.number().nullish(),
    created_at: z.string(),
    playback_count: z.number().nullish(),
    likes_count: z.number().nullish(),
    reposts_count: z.number().nullish(),
    comment_count: z.number().nullish(),
    downloadable: z.boolean().nullish(),
    purchase_url: z.string().nullish(),
    user: z.object({ id: z.number(), username: z.string() }).passthrough()
  })
  .passthrough();

export type ScTrack = z.infer<typeof scTrackSchema>;

export const searchResponseSchema = z
  .object({ collection: z.array(z.unknown()), next_href: z.string().nullish() })
  .passthrough();

export function toRawTrack(t: ScTrack): RawTrack {
  return {
    id: String(t.id),
    title: t.title,
    uploader: t.user.username,
    uploaderId: String(t.user.id),
    permalinkUrl: t.permalink_url,
    artworkUrl: t.artwork_url ?? null,
    description: t.description ?? null,
    genre: t.genre?.trim() || null,
    tags: t.tag_list ?? "",
    durationMs: t.full_duration ?? t.duration,
    uploadedAt: new Date(t.created_at),
    plays: t.playback_count ?? 0,
    likes: t.likes_count ?? 0,
    reposts: t.reposts_count ?? 0,
    comments: t.comment_count ?? 0,
    downloadable: t.downloadable ?? false,
    purchaseUrl: t.purchase_url?.trim() || null
  };
}

/** One entry of the logged-in home stream (`/stream`): a post or repost by someone the user follows. */
export const streamResponseSchema = z
  .object({
    collection: z.array(
      z
        .object({ type: z.string(), created_at: z.string().nullish(), track: z.unknown().optional() })
        .passthrough()
    ),
    next_href: z.string().nullish()
  })
  .passthrough();

/** `/me/track_likes/ids` and `/me/track_reposts/ids`: plain track ids. */
export const idsResponseSchema = z
  .object({ collection: z.array(z.number()), next_href: z.string().nullish() })
  .passthrough();

export const meSchema = z.object({ id: z.number() }).passthrough();
