import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import type { Region, Rgb, WledCatalog } from "@backend/nest/features/led/led.types";
import { steadyTempo } from "@backend/nest/features/led/tempo";
import type { VersionPick } from "@backend/nest/features/led/version-picks";
import {
  effectsOf,
  lightAt,
  moreVersions,
  partsOf,
  restPicks,
  versionOf,
  withOffers,
  withPicks,
  type Look,
  type Part
} from "@render/utils/region-versions";
import { expect, it } from "vitest";

const names = ["Solid", "Fest Laser", "Fest Collide", "Fest Counter Waves", "Fest Shutter"];
const effects = [...names, "Fest Bars Jump Out Duo", "Fest Ends", "Fest Spotlight", "Fest Meteor"];
const catalog = {
  effects,
  fxdata: effects.map(() => ";;!;1;sx=200,ix=64,c1=64"),
  paletteDefs: {}
} as unknown as WledCatalog;
const BLUE: Rgb = [0, 60, 255];
const CYAN: Rgb = [0, 230, 255];
const tempo = steadyTempo(500);

const region = (id: string, label: string, startMs: number, more: Partial<Region> = {}): Region => {
  const { effect, ...rest } = more;
  return {
    id,
    songId: "s",
    label,
    startMs,
    endMs: startMs + 8000,
    ...rest,
    effect: {
      ...DEFAULT_WLED_EFFECT,
      fx: effects.indexOf("Fest Meteor"),
      fxName: "Fest Meteor",
      period: 1,
      clock: true,
      col: [BLUE, [0, 0, 0], CYAN],
      ...effect
    }
  } as Region;
};
const byId = (...all: Region[]) => Object.fromEntries(all.map((r) => [r.id, r]));
const parts = (regions: Record<string, Region>, picks: VersionPick[] = []) =>
  partsOf(regions, catalog, [BLUE, CYAN], picks);

const show = byId(
  region("a", "Drop: Meteor", 0),
  region("top", "Vocal: Glow", 0, { layer: 1, effect: { col: [CYAN, [0, 0, 0], BLUE] } as never }),
  region("b", "Drop: Meteor", 8000),
  region("fill", "Drop fill: Glitter", 16_000),
  region("short", "Break: Phaser", 24_000, { endMs: 25_000 })
);

it("offers one part for regions with the same look, today's look among its versions", () => {
  const [part, ...others] = parts(show);
  expect(others.map((p) => p.ids)).toEqual([["fill"]]);
  expect(part.ids).toEqual(["a", "b"]);
  expect(part.versions).toHaveLength(4);
  expect(part.versions.filter((v) => v.key === "now")).toHaveLength(1);
  expect(part.versions.filter((v) => v.favourite === "robin")).toHaveLength(1);
  expect(parts(show)).toEqual(parts(show)); // the same at every opening
});

it("puts a pick on every region of the part, without the line made for the old look", () => {
  const all = parts(show);
  const version = all[0].versions.find((v) => v.look && v.colors)!;
  const next = withPicks(show, all, { a: version.key }, catalog, tempo, [BLUE, CYAN]);
  for (const id of ["a", "b"]) {
    expect(next[id].effect).toMatchObject({ fxName: version.look![0], period: version.look![1] });
    expect(effects[next[id].effect.fx]).toBe(version.look![0]);
    expect(next[id].effect.col).toEqual([CYAN, [0, 0, 0], BLUE]);
    expect(next[id].label).toBe(`Drop: ${version.look![0].slice(5)}`);
    expect([next[id].startMs, next[id].endMs]).toEqual([show[id].startMs, show[id].endMs]);
  }
  expect(next.top).toBeUndefined();
  expect(next.fill).toBe(show.fill);
  // today's look, or none of them: nothing changes
  for (const key of ["now", "none"])
    expect(withPicks(show, all, { a: key }, catalog, tempo, [BLUE, CYAN])).toEqual(show);
});

it("a line on top that runs on into the next part changes only over the picked one", () => {
  const line = region("line", "Vocal: Glow", 4000, {
    endMs: 20_000,
    layer: 1,
    effect: { col: [CYAN, [0, 0, 0], BLUE] } as never
  });
  const hits = region("hits", "Hit: Solid", 8000, {
    layer: 2,
    effect: {
      fx: 0,
      fxName: "Solid",
      col: [
        [255, 255, 255],
        [0, 0, 0],
        [0, 0, 0]
      ]
    } as never
  });
  const base = region("mid", "Drop: Meteor", 8000);
  const all = {
    ...byId(line, base, hits),
    copy: { ...line, id: "copy", startMs: 40_000, endMs: 56_000, parentId: "line" }
  };
  const spans = (next: Record<string, Region>) =>
    Object.values(next)
      .filter((r) => r.layer === 1 && r.id !== "copy")
      .sort((a, b) => a.startMs - b.startMs)
      .map((r) => [r.startMs, r.endMs, r.effect.col[0].join()]);
  const put = (v: Parameters<typeof versionOf>[2]) =>
    versionOf(all, base, v, catalog, tempo, [BLUE, CYAN]);
  const clean = put({ key: "k", look: ["Fest Laser", 2] });
  expect(spans(clean)).toEqual([
    [4000, 8000, "0,230,255"],
    [16_000, 20_000, "0,230,255"]
  ]);
  expect(clean.hits).toBe(hits);
  expect(clean.copy.parentId).toBeUndefined();
  expect(clean.copy.effect).toEqual(line.effect);
  expect(spans(put({ key: "k", colors: "Swapped" }))).toEqual([
    [4000, 8000, "0,230,255"],
    [8000, 16_000, "0,60,255"],
    [16_000, 20_000, "0,230,255"]
  ]);
  expect(spans(all)).toEqual([[4000, 20_000, "0,230,255"]]);
});

it("another look moves once a beat in a drop, every two beats in a half-time one", () => {
  const period = (base: Region) => {
    const v = { key: "k", look: ["Fest Laser", 1] as [string, number] };
    return versionOf(byId(base), base, v, catalog, tempo, [BLUE, CYAN])[base.id].effect.period;
  };
  expect(period(region("x", "Drop: Meteor", 0))).toBe(1);
  expect(period(region("x", "Drop: Meteor", 0, { effect: { period: 2 } as never }))).toBe(2);
  // there and back in two beats is one move a beat
  const waves = { period: 2, fxName: "Fest Waves" } as never;
  expect(period(region("x", "Drop: Waves", 0, { effect: waves }))).toBe(1);
});

it("a linked copy keeps its link when its original changes, else it gets its own look", () => {
  const linked = byId(region("a", "Drop: Meteor", 0), {
    ...region("b", "Drop: Meteor", 8000),
    parentId: "a"
  });
  const all = parts(linked);
  const key = all[0].versions.find((v) => v.look)!.key;
  const next = withPicks(linked, all, { a: key }, catalog, tempo, [BLUE, CYAN]);
  expect(next.b.parentId).toBe("a");
  const alone = byId(linked.b, { ...linked.a, label: "Break: Meteor", hidden: true });
  const own = withPicks(alone, parts(alone), { b: key }, catalog, tempo, [BLUE, CYAN]);
  expect(own.b.parentId).toBeUndefined();
  expect(own.b.effect.fxName).not.toBe("Fest Meteor");
});

it("a build still opens towards its end with another effect", () => {
  const base = region("x", "Build: Ends", 0);
  const next = versionOf(
    byId(base),
    base,
    { key: "k", look: ["Fest Spotlight", 1] },
    catalog,
    tempo,
    [BLUE, CYAN]
  );
  expect(next.x.automation?.ix?.map((k) => k.v)).toEqual([10, 255]);
});

it("offers the short fills too, growing to full over their length", () => {
  const short = (id: string, label: string, startMs: number) =>
    region(id, label, startMs, { endMs: startMs + 1000 });
  const song = byId(
    short("comet", "Fill: Comet", 9000),
    short("strobe", "Fill: Strobe", 10_000),
    region("d", "Drop: Meteor", 11_000),
    short("stop", "Fill stop", 19_000)
  );
  const found = partsOf(song, catalog, [BLUE, CYAN]);
  expect(found.map((p) => p.ids)).toEqual([["comet"], ["strobe"], ["d"]]);
  expect(found[1].versions.some((v) => v.look?.[0] === "Fest Ends")).toBe(true);
  const put = (look: [string, number]) =>
    versionOf(song, song.strobe, { key: "k", look }, catalog, tempo, [BLUE, CYAN]).strobe;
  for (const param of ["ix", "bri"] as const) {
    const [from, to] = put(["Fest Ends", 1]).automation![param]!.map((k) => k.v as number);
    expect(to).toBeGreaterThan(from);
  }
  // no slider opens it: once over the whole fill
  expect(put(["Fest Laser", 1]).effect).toMatchObject({ period: 2, periodFit: 1 });
});

it("a version is not black where the app can't draw today's effect", () => {
  const base = region("x", "Drop: ?", 0, { effect: { fx: 99, fxName: "Fest Gone" } as never });
  const look = { key: "k", look: ["Fest Collide", 2] as [string, number] };
  const next = versionOf(byId(base), base, look, catalog, tempo, [BLUE, CYAN]);
  expect(next.x.effect.bri).toBe(255);
});

it("offers only the song's own two colors, however many looks are asked for", () => {
  let part = parts(show)[0];
  for (let i = 0; i < 4; i++)
    part = { ...part, versions: [...part.versions, ...moreVersions(part, catalog, [BLUE, CYAN])] };
  const own = [BLUE, CYAN, [0, 0, 0]].map(String);
  for (const v of part.versions) {
    const { a } = versionOf(show, show.a, v, catalog, tempo, [BLUE, CYAN]);
    for (const c of a.effect.col) expect(own).toContain(String(c));
  }
  // stored when versions had colors of their own
  const old = [{ key: "Fest Ends|Gold", effect: "Fest Laser", colors: "Gold" }];
  expect(withOffers(part, old, catalog)).toBe(part);
});

it("a part in other colors gets versions in the song's two, curves too", () => {
  const GOLD: Rgb = [255, 110, 0];
  const VIOLET: Rgb = [120, 0, 255];
  const automation = {
    col0: [
      { t: 0, v: VIOLET, bend: 0 },
      { t: 8000, v: GOLD, bend: 0 }
    ]
  };
  const effect = { col: [VIOLET, [0, 0, 0], [0, 0, 0]] } as never;
  const gold = byId(region("g", "Drop: Meteor", 0, { automation, effect }));
  const [part] = parts(gold);
  const all = [...part.versions, ...moreVersions(part, catalog, [BLUE, CYAN])];
  // today's effect in the song's colors is always among the first ones
  expect(part.versions.some((v) => !v.look && v.colors === "Song")).toBe(true);
  for (const v of all.filter((v) => v.key !== "now")) {
    const { g } = versionOf(gold, gold.g, v, catalog, tempo, [BLUE, CYAN]);
    const swapped = v.colors === "Swapped";
    expect(g.effect.col[0]).toEqual(swapped ? CYAN : BLUE);
    if (g.automation?.col0)
      expect(g.automation.col0.map((k) => k.v)).toEqual(swapped ? [CYAN, BLUE] : [BLUE, CYAN]);
  }
});

it("gives four others each time, never one shown before, until every look was shown", () => {
  let part: Part = parts(show)[0];
  const first = part.versions;
  let rounds = 0;
  for (;;) {
    const others = moreVersions(part, catalog, [BLUE, CYAN]);
    if (!others.length) break;
    // full rounds up to the last one, in the first of them four different effects
    if (others.length < 4)
      expect(
        moreVersions({ ...part, versions: [...part.versions, ...others] }, catalog, [BLUE, CYAN])
      ).toEqual([]);
    if (!rounds) expect(new Set(others.map((v) => v.look![0])).size).toBe(4);
    part = { ...part, versions: [...part.versions, ...others] };
    rounds++;
  }
  expect(rounds).toBeGreaterThan(1);
  const keys = part.versions.map((v) => v.key);
  expect(new Set(keys).size).toBe(keys.length);
  // the same rounds again from what was stored
  const offers = part.versions.map((v) => ({
    key: v.key,
    effect: effectsOf(v) ?? "Fest Meteor",
    colors: v.colors
  }));
  expect(withOffers({ ...part, versions: first }, offers, catalog).versions).toEqual(part.versions);
});

it("offers other looks in another song, also after the DJ has picked some", () => {
  const moves = ["Beams Sway Mix", "Beams Rush Out Hue", "Bars Pulse", "Bars Sweep", "Dots Swing", "Dots Rush Duo", "Fills Sweep In Duo", "Fills Rush Mix", "Waves Fade Duo", "Clouds Fade Mix"]; // prettier-ignore
  const many = moves.map((move) => `Fest ${move}`);
  const wide = {
    ...catalog,
    effects: [...effects, "Fest Aurora", "Fest Drift", "Fest Phaser", ...many]
  };
  const picks = ["Fest Drift", "Fest Phaser"].map((effect): VersionPick => {
    return { at: "", regionId: "r", kind: "Break", picked: "x", offers: [{ key: "x", effect }] };
  });
  for (const before of [[], picks]) {
    const songs = Array.from({ length: 12 }, (_, i) => {
      const base = region("a", "Break: Meteor", 0, { songId: `10453692${i}` });
      const [part] = partsOf(byId(base), wide, [BLUE, CYAN], before);
      return part.versions.flatMap((v) => v.look?.[0] ?? []);
    });
    expect(new Set(songs.map((s) => [...s].sort().join())).size).toBeGreaterThan(7);
    expect(new Set(songs.flat()).size).toBeGreaterThan(7);
  }
});

it("learns what the DJ likes in a kind of part, from other songs too", () => {
  const pick = (kind: string, picked: string): VersionPick => ({
    at: "",
    regionId: "r",
    kind,
    picked,
    offers: [
      { key: "now", effect: "Fest Meteor" },
      { key: "x", effect: "Fest Shutter", colors: "Gold" },
      { key: "y", effect: "Fest Laser" }
    ]
  });
  const first = (picks: VersionPick[]) => parts(show, picks)[0].versions.find((v) => v.favourite)!;
  const best = first([pick("Drop", "x")]);
  expect(best.favourite).toBe("dj");
  expect(best.look?.slice(0, 2)).toEqual(["Fest Shutter", 1]); // with the song's own sliders
  expect(first([pick("Drop", "y")]).look?.[0]).toBe("Fest Laser");
  // liked in a break says nothing about drops; refused ones go last
  expect(first([pick("Break", "x")])).toEqual(first([]));
  const refused = parts(show, [pick("Drop", "none")])[0].versions.map((v) => v.look?.[0]);
  expect(refused).not.toContain("Fest Shutter");
});

it("plays an effect with other sliders in other songs, the same ones each time in one song", () => {
  const all = { ...catalog, effects: [...effects, "Fest Clouds Fade Mix"] } as WledCatalog;
  const setIn = (songId: string) => {
    const part = partsOf(byId({ ...region("a", "Drop: Meteor", 0), songId }), all, [BLUE, CYAN])[0];
    const rounds: Part["versions"] = [...part.versions];
    for (let i = 0; i < 9; i++)
      rounds.push(...moreVersions({ ...part, versions: rounds }, all, [BLUE, CYAN]));
    const { look } = rounds.find((v) => v.look?.[0] === "Fest Clouds Fade Mix")!;
    return JSON.stringify(look![2]);
  };
  const songs = Array.from({ length: 12 }, (_, i) => `song ${i}`);
  expect(new Set(songs.map(setIn)).size).toBeGreaterThan(2);
  expect(songs.map(setIn)).toEqual(songs.map(setIn));
  // a build keeps the sliders it opens with
  const build = partsOf(byId(region("b", "Build: Meteor", 0)), all, [BLUE, CYAN])[0];
  const spot = build.versions.find((v) => v.look?.[0] === "Fest Spotlight");
  if (spot) expect(spot.look![2]).toEqual({ c3: 16 });
});

it("picks the rest after the DJ's picks: another liked family, else the part stays", () => {
  const song = byId(
    region("a", "Drop: Meteor", 0),
    region("b", "Drop: Laser", 8000, { effect: { fx: effects.indexOf("Fest Laser") } as never }),
    region("c", "Break: Meteor", 16_000)
  );
  const liked = (effect: string, more = {}): VersionPick => {
    const offers = [{ key: "x", effect }];
    return { at: "", regionId: "r", kind: "Drop", picked: "x", offers, ...more };
  };
  const all = parts(song);
  const rest = (picks: VersionPick[], picked = {}) =>
    restPicks(all, picked, catalog, [BLUE, CYAN], picks).map((r) => {
      const v = r.part.versions.find((v) => v.key === r.picked)!;
      return [r.part.base.id, v.look?.[0] ?? v.key];
    });
  const kept = [["a", "now"], ["b", "now"], ["c", "now"]]; // prettier-ignore
  expect(rest([])).toEqual(kept);
  // one liked effect goes in once, not into every drop
  expect(rest([liked("Fest Shutter")])).toEqual([["a", "Fest Shutter"], ...kept.slice(1)]);
  // the DJ's own picks stay, and what they show isn't taken again
  const mine = all[0].versions.concat(moreVersions(all[0], catalog, [BLUE, CYAN]));
  const shutter = mine.find((v) => v.look?.[0] === "Fest Shutter" && !v.second)!;
  all[0] = { ...all[0], versions: mine };
  expect(rest([liked("Fest Shutter")], { a: shutter.key })).toEqual(kept.slice(1));
  // what was picked for them teaches nothing
  expect(rest([liked("Fest Shutter", { auto: true })])).toEqual(kept);
});

it("starts a look that peaks between the beats at its peak, so it lands on them", () => {
  const all = {
    ...catalog,
    effects: [...effects, "Fest Fills Swing In Swell"],
    fxdata: [...catalog.fxdata, ";;!;1;sx=200,c1=32,c3=1"] // the strip's own defaults for it
  } as WledCatalog;
  const base = region("a", "Drop: Meteor", 0);
  const lit = (r: Region, beat: number) =>
    lightAt([r], all, tempo, beat * 500).reduce((sum, v) => sum + v, 0);
  const played = (label: string) => {
    const from = { ...base, label };
    const look: Look = ["Fest Fills Swing In Swell", 2];
    const v = { key: "x", look };
    return versionOf(byId(from), from, v, all, tempo, [BLUE, CYAN]).a;
  };
  const drop = played("Drop: Meteor");
  expect(drop.effect.startCycle).toBeCloseTo(0.5, 1);
  // half the cycle later, on the beat between two moves, it is dark
  expect(lit(drop, 2)).toBeGreaterThan(3 * lit(drop, 3));
  // a rise climbs once over its length: from its start
  expect(played("Rise: Meteor").effect.startCycle).toBeUndefined();
});

it("keeps a look that lights up at once at its cycle's start there, so no hit comes before its beat", () => {
  const all = {
    ...catalog,
    effects: [...effects, "Fest Pulse Wave"],
    fxdata: [...catalog.fxdata, ";;!;1;sx=200,ix=24,c1=32,c2=64"] // the strip's own defaults for it
  } as WledCatalog;
  const base = region("a", "Drop: Meteor", 0);
  const v = { key: "x", look: ["Fest Pulse Wave", 1] as Look };
  const { a } = versionOf(byId(base), base, v, all, tempo, [BLUE, CYAN]);
  expect(a.effect.startCycle).toBeUndefined();
  // just before the region ends the last wave is out, no new one has started
  const lit = (ms: number) => lightAt([a], all, tempo, ms).reduce((sum, x) => sum + x, 0);
  expect(lit(a.endMs - 30)).toBeLessThan(0.1 * lit(0));
});

it("opens a build's look with its own slider, from what opened the look before", () => {
  const all = { ...catalog, effects: [...effects, "Fest Step Chase"] } as WledCatalog;
  const build = region("a", "Build: Meteor", 0);
  const v = { key: "x", look: ["Fest Step Chase", 1] as Look };
  const { a } = versionOf(byId(build), build, v, all, tempo, [BLUE, CYAN]);
  expect(a.automation?.c2?.map((k) => k.v)).toEqual([10, 255]);
  const back = { key: "y", look: ["Fest Ends", 1] as Look };
  const curve = [0, 4000, 8000].map((t, i) => ({ t, v: [5, 30, 240][i], bend: 0 }));
  const from = { ...a, automation: { c2: curve } };
  expect(versionOf(byId(from), from, back, all, tempo, [BLUE, CYAN]).a.automation?.ix).toEqual(
    curve
  );
});
