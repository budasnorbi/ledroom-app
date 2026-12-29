import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { NO_GRID, resolveRegions } from "@backend/nest/features/led/region-links";
import type { Rgb } from "@backend/nest/features/led/led.types";
import { packLayers } from "@render/utils/region-clash";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.hoisted(() => vi.fn(async (_: unknown) => undefined));
const generatedShow = vi.hoisted(() => vi.fn());
vi.mock("@render/utils/trpc", async () =>
  (await import("../ui/trpc-mock")).trpcModule({
    useUtils: () => ({
      getSong: { getData: () => ({ Title: "Song" }) },
      wledListDevices: { fetch: async () => [{ id: "d1" }] },
      // the new firmware put an effect before the one the show uses
      wledGetCatalog: {
        fetch: async () => ({
          effects: ["Solid", "Fest New", "Fest Laser"],
          fxdata: ["", "", ""]
        })
      },
      client: { generatedShow: { query: generatedShow }, saveShowExample: { mutate: save } }
    })
  })
);

const RED: Rgb = [255, 0, 0];
const BLUE: Rgb = [0, 0, 255];
const effect = { ...DEFAULT_WLED_EFFECT, fx: 1, fxName: "Fest Laser" };
/** As make_show.py writes them: the vocal glow always on layer 2 (0-based), also with layer 1 free. */
const show = {
  songId: "s",
  palette: [RED, BLUE],
  regions: [
    { id: "base", songId: "s", label: "Break", startMs: 0, endMs: 8000, effect },
    { id: "voice", songId: "s", label: "Vocal", startMs: 0, endMs: 8000, layer: 2, effect }
  ],
  reasons: [{ why: "a" }, { why: "b" }],
  design: {}
};

describe("tools/show-gen/db.ts", () => {
  it("keeps the arrangement's doubts with the show, and drops them with the next one", async () => {
    const doubt = "arrangement at bar 5: the voice comes in, no region starts there";
    fs.writeFileSync(file, JSON.stringify({ ...show, doubts: [doubt, "drop at bar 9: weak"] }));
    await db("write", file);
    expect(repo.getSongData("showDoubts", "s")).toEqual([doubt]);
    fs.writeFileSync(file, JSON.stringify({ ...show, doubts: [] }));
    await db("write", file);
    expect(repo.getSongData("showDoubts", "s")).toBeNull();
  });

  const argv = process.argv;
  let repo: InMemoryTimelineRepository;
  let file: string;
  /** Runs db.ts as run.mjs does, on `repo`; returns what it prints. */
  const db = async (...args: string[]) => {
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((s) => void out.push(String(s)));
    vi.resetModules(); // the script runs on import: again for every command
    const { SqliteTimelineRepository } = await import("@backend/nest/features/led/timeline.sqlite");
    vi.spyOn(SqliteTimelineRepository, "tryOpen").mockReturnValue(repo as never);
    process.argv = ["node", "db.cjs", "test.db", ...args];
    await import("../../tools/show-gen/db");
    return out.join("\n");
  };
  beforeEach(() => {
    repo = new InMemoryTimelineRepository();
    file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "show-db-")), "show.json");
    fs.writeFileSync(file, JSON.stringify(show));
  });
  afterEach(() => {
    process.argv = argv;
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it("control: a show nobody opened counts as not edited", async () => {
    await db("write", file);
    expect(JSON.parse(await db("untouched"))).toEqual(["s"]);
  });

  it("prints the active stage's strips first: the app reads effect numbers by its first one", async () => {
    const strip = { host: "h", latencyMs: 0, idle: "off", x: null, y: null, rotation: 0 };
    for (const id of ["a", "b", "c"]) repo.upsertDevice({ ...strip, id, name: id } as never);
    const ids = async () => JSON.parse(await db("devices")).map((d: { id: string }) => d.id);
    expect(await ids()).toEqual(["a", "b", "c"]);
    const stage = { placements: {}, objects: [] };
    repo.saveAppData("stages", {
      activeId: "club",
      stages: [
        { ...stage, id: "home", name: "Home", deviceIds: ["a"] },
        { ...stage, id: "club", name: "Club", deviceIds: ["c", "b"] }
      ]
    });
    expect(await ids()).toEqual(["c", "b", "a"]);
  });

  it("a generated show that was only opened in the editor still counts as not edited", async () => {
    await db("write", file);
    // WavesurferPlayer "ready": repack() saves what packLayers() moves, no edit by the DJ
    const { regions } = resolveRegions(repo.listRegions("s"), NO_GRID);
    for (const r of packLayers(Object.fromEntries(regions.map((r) => [r.id, r]))))
      repo.upsertRegion(r);
    expect(JSON.parse(await db("untouched"))).toEqual(["s"]);
  });

  it("keeps each song's generated show and prints the DJ's marks, of one song or all", async () => {
    await db("write", file);
    fs.writeFileSync(file, JSON.stringify({ ...show, songId: "t" }).replaceAll('"base"', '"b2"'));
    await db("write", file);
    expect(repo.listSongData("generatedShows").map(([id]) => id)).toEqual(["s", "t"]);
    expect(repo.getSongData("generatedShows", "s")).toMatchObject({ reasons: show.reasons });
    const marks = [{ at: "1", ms: 5, regions: [] }];
    repo.saveSongData("offMarks", "s", marks);
    expect(JSON.parse(await db("marks"))).toEqual({ s: marks });
    expect(JSON.parse(await db("marks", "s"))).toEqual({ s: marks });
    expect(JSON.parse(await db("marks", "t"))).toEqual({ t: [] });
  });

  it("tells the kind of part other songs play an effect in", async () => {
    const [first, ...rest] = show.regions;
    const regions = [{ ...first, label: "Build: Laser" }, ...rest];
    fs.writeFileSync(file, JSON.stringify({ ...show, regions }));
    await db("write", file);
    expect(JSON.parse(await db("used", "other")).jobs).toEqual({
      [`Build|${first.effect!.fxName}`]: 1
    });
    expect(JSON.parse(await db("used", "s")).jobs).toEqual({});
  });

  it("learns from the songs the DJ approved: their looks are liked, not used up", async () => {
    const look = (fxName: string) => ({ ...effect, fxName });
    const at = (i: number) => ({ songId: "s", startMs: i * 8000, endMs: (i + 1) * 8000 });
    const add = (id: string, i: number, label: string, fx: string) =>
      repo.upsertRegion({ id, ...at(i), label, effect: look(fx) } as never);
    add("a", 0, "Drop: Rope", "Fest Rope");
    add("b", 1, "4 Drop", "Fest Rope");
    add("c", 2, "3 Build", "Fest Note Dots");
    add("d", 3, "Region 7", "Fest Drift"); // the DJ's own, without a name: by the music there
    add("e", 4, "Region 8", "Solid");
    const played = (kind: string, name: string) => ({ kind, look: { effect: name } });
    const regions = [
      played("calm", "Fest Drift"),
      played("drop", "Fest Gone"),
      played("drop", "Solid")
    ];
    repo.saveSongData("showExamples", "s", { songId: "s", regions });
    const used = async (song: string) => JSON.parse(await db("used", song));
    // not approved yet: only used
    expect(await used("t")).toMatchObject({ approved: {}, effects: { "Fest Rope": 1 } });
    repo.saveSongSettings({ songId: "s", review: "approved" } as never);
    const after = await used("t");
    expect(after.approved).toEqual({
      "Drop|Fest Rope": 1,
      "Build|Fest Note Dots": 1,
      "Break|Fest Drift": 1
    });
    expect([after.effects, after.jobs, after.settings]).toEqual([{}, {}, {}]);
    expect(after.intros).toEqual({ "Fest Rope": 1 }); // every song still opens its own way
    expect((await used("s")).approved).toEqual({}); // a song does not learn from itself
  });

  it("tells the sliders other songs play an effect with, and the DJ's picks in Versions", async () => {
    await db("write", file);
    const pick = { at: "1", regionId: "r", kind: "Drop", picked: "now", offers: [] };
    repo.saveSongData("versionPicks", "s", [pick, { ...pick, auto: true }]); // the second not by the DJ
    const used = JSON.parse(await db("used", "other"));
    const { fxName, ix, c1, c2, c3 } = show.regions.find(
      (r) => r.effect?.fxName === "Fest Laser"
    )!.effect!;
    expect(used.settings[`${fxName}|${ix} ${c1} ${c2} ${c3}`]).toBe(1);
    expect(used.picks).toEqual({ s: [pick] });
    expect(JSON.parse(await db("used", "s")).settings).toEqual({});
  });

  /** Three parts with a voice over the first two, `fx` on every one. */
  const three = (fx: string) => {
    const look = { ...effect, fxName: fx };
    const part = (id: string, i: number) => ({
      ...{ id: `${fx}${id}`, songId: "s", label: `Break: ${fx}`, effect: look },
      ...{ startMs: i * 8000, endMs: (i + 1) * 8000 }
    });
    const voice = { ...part("v", 0), label: "Vocal", endMs: 16_000, layer: 1 };
    const regions = [part("a", 0), part("b", 1), part("c", 2), voice];
    const reasons = regions.map((r) => ({ why: r.id }));
    fs.writeFileSync(file, JSON.stringify({ ...show, regions, reasons }));
  };
  /** What plays: effect, start and end in seconds. */
  const plays = () =>
    resolveRegions(repo.listRegions("s"), NO_GRID)
      .regions.map(
        (r) => `${r.effect.fxName} ${r.layer ?? 0}: ${r.startMs / 1000}-${r.endMs / 1000}`
      )
      .sort();

  it("another show taken back with Ctrl+Z: the show before counts as the generator's again", async () => {
    three("Fest Laser");
    await db("write", file);
    const first = repo.listRegions("s");
    three("Fest Ends");
    await db("write", file, "--again");
    repo.replaceRegions("s", first); // Ctrl+Z
    expect(JSON.parse(await db("untouched"))).toEqual(["s"]);
    three("Fest Meter");
    await db("write", file, "--again");
    expect(plays()).toEqual(["Fest Meter 0: 0-8", "Fest Meter 0: 16-24", "Fest Meter 0: 8-16", "Fest Meter 1: 0-16"]); // prettier-ignore
    expect(repo.getAppData("showCorrections")).toBeFalsy(); // nothing the DJ corrected
    // neither show comes back next time, also not the one taken back
    expect(JSON.parse(await db("used", "s", "--again")).recentSongs[0].sort()).toEqual([
      "Fest Ends",
      "Fest Laser",
      "Fest Meter"
    ]);
  });

  it("another show after most parts were changed: the few new ones are not taken for the DJ's", async () => {
    const five = (fx: string) => {
      const regions = [0, 1, 2, 3, 4].map((i) => ({
        ...{ id: `${fx}${i}`, songId: "s", label: `Break: ${fx}` },
        ...{ effect: { ...effect, fxName: fx }, startMs: i * 8000, endMs: (i + 1) * 8000 }
      }));
      fs.writeFileSync(file, JSON.stringify({ ...show, regions, reasons: [] }));
    };
    five("Fest Laser");
    await db("write", file);
    for (const r of resolveRegions(repo.listRegions("s"), NO_GRID).regions)
      if (!r.id.endsWith("0"))
        repo.upsertRegion({ ...r, effect: { ...r.effect, fxName: "Fest Drift" } });
    for (const next of ["Fest Ends", "Fest Meter"]) {
      five(next);
      await db("write", file, "--again");
      expect(plays()[4]).toBe(`${next} 0: 0-8`);
    }
  });

  it("another show: not the last ones' effects, the parts the DJ changed stay, also the time after", async () => {
    three("Fest Laser");
    await db("write", file);
    const edit = resolveRegions(repo.listRegions("s"), NO_GRID).regions.find((r) =>
      r.id.endsWith("b")
    )!;
    repo.upsertRegion({ ...edit, effect: { ...edit.effect, fxName: "Fest Drift" } });
    const before = async () => JSON.parse(await db("used", "s", "--again")).recentSongs[0].sort();
    expect(await before()).toEqual(["Fest Drift", "Fest Laser"]);
    expect(JSON.parse(await db("used", "s")).recentSongs).toEqual([]);
    for (const next of ["Fest Ends", "Fest Meter"]) {
      three(next);
      await db("write", file, "--again");
      expect(plays()).toEqual(
        // the voice over the kept part stays as it was too, and the new one ends where it starts
        ["Fest Drift 0: 8-16", "Fest Laser 1: 8-16", `${next} 0: 0-8`, `${next} 0: 16-24`, `${next} 1: 0-8`].sort() // prettier-ignore
      );
    }
    expect(await before()).toEqual(["Fest Drift", "Fest Ends", "Fest Laser", "Fest Meter"]);
    // the reasons still run parallel to the regions
    const made = repo.getSongData("generatedShows", "s") as typeof show;
    expect(made.reasons.map((r) => r.why)).toEqual(["Fest Metera", "Fest Meterc", "Fest Meterv"]);
    expect(made.regions.map((r) => r.id)).toEqual(["Fest Metera", "Fest Meterc", "Fest Meterv"]);
  });

  it("another show: the parts the DJ picked as they are stay; nothing touched, nothing stays", async () => {
    three("Fest Laser");
    await db("write", file);
    three("Fest Ends");
    await db("write", file, "--again");
    expect(plays().join()).not.toContain("Laser");
    const pick = { at: "1", regionId: "Fest Endsa", kind: "Break", picked: "now", offers: [] };
    repo.saveSongData("versionPicks", "s", [{ ...pick, auto: true }]);
    three("Fest Meter");
    await db("write", file, "--again");
    expect(plays().join()).not.toContain("Ends");
    repo.saveSongData("versionPicks", "s", [{ ...pick, regionId: "Fest Metera" }]);
    three("Fest Drift");
    await db("write", file, "--again");
    // all three look alike: picked together in Versions
    expect(plays().join()).not.toContain("Drift");
  });

  it("changes only the marked parts and those that look like them; the marks are dealt with then", async () => {
    three("Fest Laser");
    await db("write", file);
    const at = { at: "1", ms: 9000 };
    const mark = (id: string, layer = 1) => ({ ...at, regions: [{ id, label: "", layer }] });
    // another look on the first part: not like the marked one
    const first = resolveRegions(repo.listRegions("s"), NO_GRID).regions.find((r) =>
      r.id.endsWith("a")
    )!;
    repo.upsertRegion({ ...first, effect: { ...first.effect, fxName: "Fest Drift" } });
    repo.saveSongData("offMarks", "s", [mark("Fest Laserb"), mark("gone"), mark("Fest Laserv", 2)]);
    three("Fest Ends");
    expect(await db("write", file, "--marked")).toContain("1 stretches kept");
    expect(plays()).toEqual([
      "Fest Drift 0: 0-8",
      "Fest Ends 0: 16-24",
      "Fest Ends 0: 8-16",
      "Fest Ends 1: 8-16",
      "Fest Laser 1: 0-8"
    ]);
    expect(await db("write", file, "--marked")).toContain("no part of the show is marked");
    // the first part is still the DJ's
    three("Fest Meter");
    await db("write", file, "--again");
    expect(plays()).toContain("Fest Drift 0: 0-8");
    expect(plays().join()).not.toContain("Ends");
  });

  it("another show: what the DJ took out stays dark", async () => {
    three("Fest Laser");
    await db("write", file);
    repo.deleteRegion("Fest Laserc");
    three("Fest Ends");
    await db("write", file, "--again");
    expect(plays()).toEqual(["Fest Ends 0: 0-8", "Fest Ends 0: 8-16", "Fest Ends 1: 0-16"]);
  });

  it("makes the show on the arrangement as the DJ left it, and never over effects", async () => {
    const plain = { ...DEFAULT_WLED_EFFECT, fx: 0, fxName: "Solid" };
    const [part] = show.regions;
    const regions = [{ ...part, label: "1 Break", effect: plain }];
    fs.writeFileSync(file, JSON.stringify({ ...show, regions, reasons: [] }));
    await db("write", file);
    repo.replaceRegions("s", [
      { ...regions[0], id: "x", endMs: 3000 },
      { ...regions[0], id: "y", label: "Drop", startMs: 3000 }
    ] as never);
    expect(JSON.parse(await db("used", "s", "--arranged")).parts).toEqual([
      { startMs: 0, endMs: 3000, label: "1 Break" },
      { startMs: 3000, endMs: 8000, label: "Drop" }
    ]);
    expect(JSON.parse(await db("used", "s")).parts).toBeUndefined();
    three("Fest Laser");
    await db("write", file, "--arranged");
    expect(plays()).toHaveLength(4);
    three("Fest Ends");
    expect(await db("write", file, "--arranged")).toContain("not written");
    expect(plays().join()).not.toContain("Ends");
  });

  it("another show leaves no plain color of an arrangement the DJ moved, only effects they put on it", async () => {
    const plain = { ...DEFAULT_WLED_EFFECT, fx: 0, fxName: "Solid" };
    const [part] = show.regions;
    const regions = [{ ...part, label: "1 Break", endMs: 16000, effect: plain }];
    fs.writeFileSync(file, JSON.stringify({ ...show, regions, reasons: [] }));
    await db("write", file);
    const mine = { ...effect, fxName: "Fest Mine" };
    repo.replaceRegions("s", [
      { ...regions[0], endMs: 8000 },
      { ...regions[0], id: "y", label: "Mine", startMs: 8000, effect: mine }
    ] as never);
    three("Fest Ends");
    await db("write", file, "--again");
    expect(plays().join()).not.toContain("Solid");
    expect(plays()).toContain("Fest Ends 0: 0-8");
    expect(plays()).toContain("Fest Mine 0: 8-16");
  });

  it("another show never replaces one made by hand", async () => {
    repo.upsertRegion(show.regions[0] as never);
    expect(await db("write", file, "--again")).toContain("not written");
    expect(repo.listRegions("s")).toHaveLength(1);
  });

  it("tells which look the other songs open with", async () => {
    await db("write", file);
    expect(JSON.parse(await db("used", "other")).intros).toEqual({ "Fest Laser": 1 });
    expect(JSON.parse(await db("used", "s")).intros).toEqual({});
  });

  it("counts no arrangement in plain colors among the last songs' looks", async () => {
    await db("write", file);
    const plain = { ...effect, fx: 0, fxName: "Solid" };
    const regions = [{ ...show.regions[0], id: "p", songId: "t", effect: plain }];
    fs.writeFileSync(file, JSON.stringify({ ...show, songId: "t", regions }));
    await db("write", file);
    const { recent, recentSongs } = JSON.parse(await db("used", "other"));
    expect(recentSongs).toEqual([["Fest Laser"]]);
    expect(recent).toEqual({ "Fest Laser": 1 });
  });

  it("leaves no half backup under a backup's name when the disk is full", async () => {
    const backup = path.join(path.dirname(file), "backup.db");
    vi.doMock("better-sqlite3", () => ({
      default: class {
        prepare = () => ({
          run: (to: string) => {
            fs.writeFileSync(to, "half");
            throw new Error("database or disk is full");
          }
        });
      }
    }));
    await expect(db("backup", backup)).rejects.toThrow("disk is full");
    vi.doUnmock("better-sqlite3");
    expect(fs.existsSync(backup)).toBe(false);
  });

  it("a new show is not approved because the one it replaced was", async () => {
    await db("write", file);
    repo.saveSongSettings({ ...repo.getSongSettings("s")!, review: "approved" });
    fs.writeFileSync(
      file,
      JSON.stringify({
        ...show,
        regions: show.regions.map((r) => ({ ...r, effect: { ...effect, fxName: "Fest New" } }))
      })
    );
    await db("write", file); // run.mjs --remake
    expect(repo.getSongSettings("s")?.review ?? null).toBeNull();
  });

  it("keeps a show the DJ made by hand before a generated one replaces it", async () => {
    const mine = { ...show.regions[0], id: "mine", label: "By hand" };
    repo.upsertRegion(mine as never);
    await db("write", file);
    expect(repo.getAppData("showCorrections")).toMatchObject([
      { songId: "s", generated: [], edited: [{ id: "mine", label: "By hand" }] }
    ]);
    await db("write", file); // the generated one, not edited: nothing to keep
    expect(repo.getAppData("showCorrections")).toHaveLength(1);
  });

  it("the background show keeps the colors the DJ picked for the song before it came", async () => {
    const mine: [Rgb, Rgb] = [
      [0, 255, 0],
      [255, 255, 0]
    ];
    repo.saveSongSettings({ songId: "s", palette: mine });
    await db("write", file, "--if-empty");
    expect(repo.getSongSettings("s")?.palette).toEqual(mine);
  });

  it.each([["--if-empty"], []])(
    "colors the DJ picked before the first show stay when all shows are made again (%s)",
    async (...first) => {
      const mine: [Rgb, Rgb] = [
        [0, 255, 0],
        [255, 255, 0]
      ];
      repo.saveSongSettings({ songId: "s", palette: mine });
      await db("write", file, ...first);
      await db("write", file, "--if-untouched"); // run.mjs --remake
      await db("write", file, "--if-untouched");
      expect(repo.getSongSettings("s")?.palette).toEqual(mine);
    }
  );

  it("a new show gets new colors when the DJ picked none", async () => {
    await db("write", file);
    const palette = [BLUE, RED];
    fs.writeFileSync(file, JSON.stringify({ ...show, palette }));
    await db("write", file);
    expect(repo.getSongSettings("s")?.palette).toEqual(palette);
  });

  it("making all shows again leaves one the DJ edited, approved or cleared meanwhile", async () => {
    await db("write", file);
    const remade = path.join(path.dirname(file), "remade.json");
    fs.writeFileSync(remade, JSON.stringify({ ...show, regions: [show.regions[0]] }));
    const settings = repo.getSongSettings("s")!;

    repo.saveSongSettings({ ...settings, review: "approved" });
    await db("write", remade, "--if-untouched");
    expect(repo.listRegions("s")).toHaveLength(2);
    expect(repo.getSongSettings("s")?.review).toBe("approved");

    repo.saveSongSettings(settings);
    repo.upsertRegion({ ...show.regions[0], label: "Mine" } as never);
    await db("write", remade, "--if-untouched");
    expect(repo.listRegions("s").map((r) => "label" in r && r.label)).toContain("Mine");

    repo.clearSong("s");
    await db("write", remade, "--if-untouched");
    expect(repo.listRegions("s")).toEqual([]);
  });
});

describe("show log", () => {
  it("keeps the logged show while the stage's strip lacks its effects", async () => {
    const { saveShowExample } = await import("@render/utils/show-log");
    save.mockClear();
    generatedShow.mockResolvedValue(null);
    const flat = (v: unknown) => Array.from({ length: 16 }, () => v);
    await saveShowExample("s", {
      songEnergy: {
        beatMs: Array.from({ length: 16 }, (_, i) => i * 500),
        structure: { kind: flat("drop"), gap: flat(false), energy: flat(1), bass: flat(1) }
      },
      // a club's strip: number 1 is another effect there
      ledRegions: {
        r: {
          id: "r",
          songId: "s",
          label: "r",
          startMs: 0,
          endMs: 4000,
          effect: { ...effect, fxName: "Fest Beams" }
        }
      }
    } as never);
    expect(save).not.toHaveBeenCalled();
  });

  it("logs the generated show under its own effects after new firmware renumbered them", async () => {
    const { saveShowExample } = await import("@render/utils/show-log");
    const region = { id: "r", songId: "s", label: "r", startMs: 0, endMs: 4000 };
    // generated when Fest Laser was number 1
    generatedShow.mockResolvedValue({ at: "2026", why: {}, regions: [{ ...region, effect }] });
    const flat = (v: unknown) => Array.from({ length: 16 }, () => v);
    await saveShowExample("s", {
      songEnergy: {
        beatMs: Array.from({ length: 16 }, (_, i) => i * 500),
        structure: { kind: flat("drop"), gap: flat(false), energy: flat(1), bass: flat(1) }
      },
      // the song's own region was moved to the new number (syncEffectNames)
      ledRegions: { r: { ...region, effect: { ...effect, fx: 2 } } }
    } as never);
    const logged = save.mock.calls[0][0] as {
      regions: { look: { effect: string } }[];
      generated: { regions: { look: { effect: string } }[] };
    };
    expect(logged.regions[0].look.effect).toBe("Fest Laser");
    expect(logged.generated.regions[0].look.effect).toBe("Fest Laser");
  });
});
