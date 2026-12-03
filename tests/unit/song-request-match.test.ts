import { describe, expect, it } from "vitest";
import {
  bestMatch,
  songFromVideo,
  type MatchTrack
} from "@backend/nest/features/song-request/song-match";

const t = (name: string, artist: string, sec: number, id = name): MatchTrack => ({
  id,
  name,
  artists: [{ name: artist }],
  durationSec: sec
});

describe("song matching", () => {
  it("reads artist and title out of video titles", () => {
    expect(songFromVideo("Avicii - Levels (Official Video)", "AviciiOfficialVEVO")).toMatchObject({
      artists: ["Avicii"],
      title: "Levels"
    });
    expect(songFromVideo("Levels [Lyrics]", "Avicii - Topic")).toMatchObject({
      artists: ["Avicii"],
      title: "Levels"
    });
    expect(songFromVideo("Strobe", "deadmau5VEVO")).toMatchObject({ artists: ["deadmau5"] });
  });

  it("takes the right song, within 15 % of the length", () => {
    const want = { title: "Levels", artists: ["Avicii"], durationSec: 200 };
    const live = t("Levels - Live", "Avicii", 420, "live");
    const cover = t("Levels", "Karaoke Band", 199, "cover");
    const right = t("Levels - Radio Edit", "Avicii", 199, "radio");
    const exact = t("Levels", "Avicii", 203, "exact");
    expect(bestMatch([live, cover, right, exact], want)?.id).toBe("exact");
    expect(bestMatch([live, cover], want)).toBeNull();
    // without a known length any version of the title by the artist will do
    expect(bestMatch([live], { ...want, durationSec: null })).toBeNull(); // "live" is an extra word
    expect(bestMatch([exact], { title: "Levels", artists: [], durationSec: null })?.id).toBe(
      "exact"
    );
    expect(
      bestMatch([t("Beyoncé Halo", "Beyoncé", 260, "halo")], {
        title: "beyonce halo",
        artists: ["Beyonce"],
        durationSec: null
      })
    ).not.toBeNull();
  });
});
