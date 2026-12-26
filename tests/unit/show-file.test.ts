import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import type { Region } from "@backend/nest/features/led/led.types";
import {
  makeShowFile,
  placeShow,
  readShowFile,
  showMismatch,
  type ShowSong
} from "@render/utils/show-file";
import { describe, expect, it } from "vitest";

const beats = (firstMs: number, beatMs = 500) =>
  Array.from({ length: 100 }, (_, i) => firstMs + i * beatMs);
const song = (over: Partial<ShowSong> = {}, firstMs = 0): ShowSong => ({
  id: "mine",
  title: "Song",
  artist: "Artist",
  durationMs: 50_000,
  grid: { bpm: 120, beatTimesMs: beats(firstMs), firstBarMs: firstMs },
  ...over
});
const region = (
  id: string,
  startMs: number,
  endMs: number,
  extra: Partial<Region> = {}
): Region => ({
  id,
  songId: "mine",
  label: id,
  startMs,
  endMs,
  effect: { ...DEFAULT_WLED_EFFECT, fx: 1, fxName: "Pulse" },
  ...extra
});
const groups = [
  { id: "g1", name: "Left" },
  { id: "g2", name: "Unused" }
];
/** Saved by one DJ, read by the other. */
const sent = (regions: Region[], from = song()) =>
  readShowFile(JSON.stringify(makeShowFile(from, regions, groups)));

describe("show file", () => {
  it("puts the show on the other DJ's song, with ids of its own", () => {
    const file = sent([
      region("a", 1000, 3000, { groupId: "x" }),
      region("b", 4000, 6000, { parentId: "a", groupId: "x" })
    ]);
    expect(JSON.stringify(file)).not.toContain("mine");
    const { regions, missing } = placeShow(file, song({ id: "theirs" }), [], undefined);
    const [a, b] = regions;
    expect(regions.map((r) => [r.songId, r.startMs, r.endMs])).toEqual([
      ["theirs", 1000, 3000],
      ["theirs", 4000, 6000]
    ]);
    expect(a.id).not.toBe("a");
    expect(b.parentId).toBe(a.id);
    expect(a.groupId).toBe(b.groupId);
    expect(a.groupId).not.toBe("x");
    expect(missing).toEqual({ groups: [], effects: [] });
  });

  it("follows a beat grid a little to the side, not one far off", () => {
    const file = sent([region("a", 1000, 3000)]);
    const at = (firstMs: number) => placeShow(file, song({}, firstMs), [], undefined).regions[0];
    expect([at(26).startMs, at(26).endMs]).toEqual([1026, 3026]);
    expect([at(200).startMs, at(200).endMs]).toEqual([1000, 3000]);
    const none = song({ grid: { bpm: null, beatTimesMs: [] } });
    expect(placeShow(file, none, [], undefined).regions[0].startMs).toBe(1000);
  });

  it("cuts what runs past the end; a copy whose original is past it stands alone", () => {
    const file = sent([
      region("late", 45_000, 47_000),
      region("copy", 1000, 3000, { parentId: "late" }),
      region("cut", 39_000, 41_000, {
        automation: {
          bri: [
            { t: 0, v: 0, bend: 0 },
            { t: 2000, v: 200, bend: 0 }
          ]
        }
      })
    ]);
    const { regions } = placeShow(file, song({ durationMs: 40_000 }), [], undefined);
    expect(regions.map((r) => r.label)).toEqual(["copy", "cut"]);
    expect(regions[0].parentId).toBeUndefined();
    expect(regions[1].endMs).toBe(40_000);
    expect(Math.max(...regions[1].automation!.bri!.map((k) => k.t))).toBeLessThanOrEqual(1000);
  });

  it("links copies only to an original", () => {
    const file = sent([
      region("copy", 0, 1000, { parentId: "a" }),
      region("a", 1000, 2000),
      region("copy of copy", 2000, 3000, { parentId: "copy" }),
      region("own", 3000, 4000, { parentId: "own" })
    ]);
    const { regions } = placeShow(file, song(), [], undefined);
    expect(regions.map((r) => r.parentId)).toEqual([
      regions[1].id,
      undefined,
      undefined,
      undefined
    ]);
  });

  it("finds groups and effects by name, and says which are missing", () => {
    const file = sent([region("a", 1000, 3000, { stripGroup: "g1" })]);
    expect(file.groups).toEqual([groups[0]]);
    const found = placeShow(file, song(), [{ id: "own", name: "left" }], ["Solid", "X", "Pulse"]);
    expect(found.regions[0].stripGroup).toBe("own");
    expect(found.regions[0].effect.fx).toBe(2);
    expect(found.missing).toEqual({ groups: [], effects: [] });
    const lost = placeShow(file, song(), [], ["Solid"]);
    expect(lost.regions[0].stripGroup).toBeUndefined();
    expect(lost.missing).toEqual({ groups: ["Left"], effects: ["Pulse"] });
  });

  it("tells another song or version from the same one", () => {
    const file = sent([region("a", 1000, 3000)]);
    expect(showMismatch(file, song({ title: " song", durationMs: 50_050 }))).toBeNull();
    expect(showMismatch(file, song({ title: "Other" }))).toContain('"Other"');
    expect(showMismatch(file, song({ durationMs: 200_000 }))).toContain("3:20");
  });

  it("refuses files it cannot use", () => {
    const file = makeShowFile(song(), [region("a", 1000, 3000)], []);
    const read = (change: object) => () => readShowFile(JSON.stringify({ ...file, ...change }));
    expect(() => readShowFile("hello")).toThrow("not a LEDroom show");
    expect(() => readShowFile("null")).toThrow("not a LEDroom show");
    expect(read({ version: 2 })).toThrow("newer LEDroom");
    expect(read({ regions: [{ id: "a", startMs: 0 }] })).toThrow("damaged");
    const [one] = file.regions;
    expect(read({ regions: [one, one] })).toThrow("damaged");
    expect(read({ regions: [] })).toThrow("damaged");
  });
});
