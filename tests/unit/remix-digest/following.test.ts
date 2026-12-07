import { describe, expect, it } from "vitest";
import { defaultConfig } from "@backend/nest/features/remix-digest/digest.schemas";
import { DAY_MS, type RawTrack } from "@backend/nest/features/remix-digest/lib/candidate";
import { selectFollowing } from "@backend/nest/features/remix-digest/lib/following";

const now = new Date("2026-12-07T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);

function track(id: string, over: Partial<RawTrack> = {}): RawTrack {
  return {
    id,
    title: "Fred again.. - Delilah (Someone Bootleg)",
    uploader: "someone",
    uploaderId: "42",
    permalinkUrl: `https://soundcloud.com/someone/${id}`,
    artworkUrl: null,
    description: null,
    genre: "House",
    tags: "",
    durationMs: 200_000,
    uploadedAt: ago(5),
    plays: 50_000,
    likes: 100,
    reposts: 10,
    comments: 1,
    downloadable: true,
    purchaseUrl: null,
    ...over
  };
}

describe("selectFollowing", () => {
  const own = { meId: "me", likedOrReposted: new Set(["liked"]) };

  it("drops liked/reposted tracks and own uploads, and counts them", () => {
    const { groups, hiddenOwn } = selectFollowing(
      [
        { track: track("liked"), postedAt: ago(1) },
        { track: track("mine", { uploaderId: "me" }), postedAt: ago(1) },
        { track: track("keep"), postedAt: ago(1) }
      ],
      own,
      defaultConfig,
      now
    );
    expect(groups.flatMap((g) => g.items.map((i) => i.id))).toEqual(["keep"]);
    expect(hiddenOwn).toBe(2);
  });

  it("applies the feed filters: remix type and free download", () => {
    const { groups } = selectFollowing(
      [
        { track: track("orig", { title: "Fred again.. - Delilah" }), postedAt: ago(1) },
        { track: track("paid", { downloadable: false }), postedAt: ago(1) },
        { track: track("ok"), postedAt: ago(1) }
      ],
      own,
      defaultConfig,
      now
    );
    expect(groups.flatMap((g) => g.items.map((i) => i.id))).toEqual(["ok"]);
  });

  it("groups versions most played first, songs by newest post", () => {
    const { groups } = selectFollowing(
      [
        { track: track("a1", { plays: 40_000 }), postedAt: ago(9) },
        {
          track: track("a2", { title: "Fred again.. - Delilah (Other Remix)", plays: 90_000 }),
          postedAt: ago(8)
        },
        { track: track("b", { title: "Artist - Other Song (X Edit)" }), postedAt: ago(2) }
      ],
      own,
      defaultConfig,
      now
    );
    expect(groups.map((g) => g.items.map((i) => i.id))).toEqual([["b"], ["a2", "a1"]]);
  });
});
