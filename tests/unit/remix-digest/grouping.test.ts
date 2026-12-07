import { describe, expect, it } from "vitest";
import { TUNING } from "@backend/nest/features/remix-digest/digest.schemas";
import { groupBySong, songTitleKey } from "@backend/nest/features/remix-digest/lib/grouping";

const kw = TUNING.remixKeywords;
const t = (
  id: string,
  title: string,
  score: number,
  seed: { key: string; title: string; label: string } | null = null
) => ({
  id,
  title,
  score,
  seed
});

describe("songTitleKey", () => {
  it("strips artist, brackets, promo noise and bare remix keywords", () => {
    expect(songTitleKey("Avicii - Levels (Skrillex Remix) [FREE DL]", kw)).toBe("levels");
    expect(songTitleKey("Levels Bootleg", kw)).toBe("levels");
    expect(songTitleKey("Avicii - Levels - Tiesto Remix", kw)).toBe("levels");
    expect(songTitleKey("Free Download: Levels (VIP Edit)", kw)).toBe("levels");
  });
});

describe("groupBySong", () => {
  it("groups by seed and by matching song names, best version first", () => {
    const seed = { key: "song:avicii|levels", title: "Levels", label: "Avicii - Levels" };
    const groups = groupBySong(
      [
        t("1", "Avicii - Levels (A Remix)", 2, seed),
        t("2", "Levels (B Bootleg)", 5),
        t("3", "Daft Punk - One More Time (C Edit)", 3),
        t("4", "Avicii - Levles (D Flip)", 1),
        t("5", "One More Time [E Remix]", 4)
      ],
      kw
    );
    expect(groups.map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([
      ["Avicii - Levels", ["2", "1"]],
      ["Daft Punk - One More Time", ["5", "3"]],
      ["Avicii - Levles", ["4"]]
    ]);
  });

  it("keeps different songs with the same name apart when their seeds differ", () => {
    const a = { key: "song:adele|hello", title: "Hello", label: "Adele - Hello" };
    const b = { key: "song:lionel richie|hello", title: "Hello", label: "Lionel Richie - Hello" };
    const groups = groupBySong(
      [t("1", "Adele - Hello (X Remix)", 2, a), t("2", "Lionel Richie - Hello (Y Edit)", 1, b)],
      kw
    );
    expect(groups).toHaveLength(2);
  });
});
