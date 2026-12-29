/**
 * The show generator's access to LEDroom's show database (run under Electron as
 * Node for better-sqlite3). Safe while the app runs: it sees the write within a second and
 * takes the open song's new show (LedService.takeOutsideShow).
 *   db.cjs <timeline.db> devices          prints the strips as JSON, the active stage's first
 *   db.cjs <timeline.db> used <songId>    prints what the other songs' shows use, and the DJ's taste:
 *                                          {effects: {name: songs}, intros: {name: songs that
 *                                           open with it}, palettes: {colors: songs},
 *                                           taste: {name: added minus removed by the DJ},
 *                                           recent: {name: last generated songs using it, the
 *                                                    latest weighing 1, then 1/2, 1/3, ...},
 *                                           recentSongs: [[names] of each, latest first],
 *                                           settings: {"effect|ix c1 c2 c3": songs},
 *                                           picks: {song: the DJ's picks in Versions},
 *                                           approved: {"Build|effect": approved songs playing it in
 *                                                      that kind of part; they are left out of
 *                                                      effects, settings and jobs}};
 *                                          with --again the song's own last shows count as the
 *                                          song before: none of their effects comes again;
 *                                          with --arranged also `parts`: the arrangement's regions
 *                                          as the DJ left them
 *   db.cjs <timeline.db> write <show.json> replaces the song's regions, sets its colors,
 *                                          keeps the show as generated (song data generatedShows)
 *                                          and the DJ's edited one it replaces (showCorrections);
 *                                          refuses a show that breaks the editor's region rules;
 *                                          with --if-empty a song that has regions is left alone,
 *                                          with --if-untouched one that `untouched` does not name,
 *                                          with --again the parts the DJ changed or picked stay,
 *                                          with --marked all but the parts they marked as off,
 *                                          with --arranged only a plain-color arrangement is replaced
 *   db.cjs <timeline.db> shows <out.json>  writes every song's regions as they are now, with the
 *                                          generator's reasons and whether the DJ edited them
 *   db.cjs <timeline.db> untouched        prints the songs whose generated show the DJ has neither
 *                                          edited nor approved
 *   db.cjs <timeline.db> backup <file>    copies the database (also while the app runs)
 *   db.cjs <timeline.db> marks [songId]    prints the moments the DJ marked as off (M key), with
 *                                          what was on air and the generator's reasons, as JSON
 */
import { SqliteTimelineRepository } from "../../src/backend/nest/features/led/timeline.sqlite";
import { roundAutomation } from "../../src/backend/nest/features/led/automation";
import {
  showBehind,
  type GeneratedShow,
  type ShowExample
} from "../../src/backend/nest/features/led/show-example";
import { StagesSchema, StoredRegionSchema } from "../../src/backend/nest/features/led/led.schemas";
import { MAX_REGION_LAYER } from "../../src/backend/nest/features/led/led.constants";
import type { Region } from "../../src/backend/nest/features/led/led.types";
import { clashes, packLayers } from "../../src/frontend/utils/region-clash";
import { recolorRegions } from "../../src/frontend/utils/recolor";
import { NO_GRID, resolveRegions } from "../../src/backend/nest/features/led/region-links";
import type { OffMark } from "../../src/backend/nest/features/led/off-marks";
import type { VersionPick } from "../../src/backend/nest/features/led/version-picks";
import { djSpans, keepSpans, played, unmarkedSpans } from "./keep";
import { tempoOf, type Tempo } from "../../src/backend/nest/features/led/tempo";
import path from "path";
import Database from "better-sqlite3";
import fs from "fs";

/** What in `regions` breaks the editor's rules: overlaps on a layer, layers past the last. */
function ruleBreaks(regions: Region[]): string[] {
  const name = (r: Region) =>
    r.label || `copy of ${regions.find((p) => p.id === r.parentId)?.label}`;
  const out: string[] = [];
  regions.forEach((r, i) => {
    if ((r.layer ?? 0) > MAX_REGION_LAYER) out.push(`${name(r)}: layer ${r.layer} past the last`);
    // each pair once: against the regions after it
    for (const o of regions.slice(i + 1))
      if (clashes({ [o.id]: o }, r))
        out.push(
          `${name(r)} overlaps ${name(o)} on layer ${r.layer ?? 0} at ${Math.round(r.startMs)} ms`
        );
  });
  return out;
}

type Generated = Record<string, GeneratedShow>;

/** The song's tempo, from what run.mjs read of it into the folder of its show. */
function tempoBeside(show: string): Tempo | null {
  const song = path.join(path.dirname(show), "song.json");
  if (!fs.existsSync(song)) return null;
  const { bpm, beats } = JSON.parse(fs.readFileSync(song, "utf8")) as {
    bpm: number;
    beats: { ms: number }[];
  };
  return tempoOf({ bpm, beats: beats.map((b) => ({ offsetMs: b.ms })), encoderDelayMs: 0 });
}

/** Only the parts the DJ marked as off (M key) get other looks. */
const marked = process.argv.includes("--marked");
/** Another show of a song: none of its last ones over again, but what the DJ made of them stays. */
const again = marked || process.argv.includes("--again");
/** The full show on the arrangement the DJ approved. */
const arranged = process.argv.includes("--arranged");
/** How many of a song's last shows its next one avoids. */
const TAKES = 3;

/** How many of the last generated songs a new show avoids the effects of first. */
const RECENT_SONGS = 12;

/**
 * A show's regions in one comparable form: key order, float noise and empty fields left out,
 * and what the app works out itself: the number of a named effect (new firmware renumbers
 * them) and the period of one fitted to its region (from the song's beat grid).
 */
const canonical = (regions: unknown[]) =>
  regions
    .map((r) =>
      JSON.stringify(r, (_, v) => {
        if (typeof v === "number") return Math.round(v * 1000) / 1000;
        if (v && typeof v === "object" && !Array.isArray(v))
          return Object.fromEntries(
            Object.entries(v)
              .filter(
                ([k, x]) =>
                  x !== null &&
                  x !== undefined &&
                  !(k === "fx" && v.fxName) &&
                  !(k === "period" && v.periodFit)
              )
              .sort(([a], [b]) => a.localeCompare(b))
          );
        return v;
      })
    )
    .sort()
    .join("\n");
/**
 * A generated region as the database gives it back: without fields the app no longer has,
 * its curves in whole values.
 */
const asStored = (region: unknown) => {
  const parsed = StoredRegionSchema.safeParse(region);
  if (!parsed.success) return region;
  const { automation } = parsed.data;
  return automation ? { ...parsed.data, automation: roundAutomation(automation) } : parsed.data;
};
/** On the layers the editor packs them to when the song is opened: that is no edit either. */
function packed(regions: unknown[]): unknown[] {
  const looks = resolveRegions(regions as Region[], NO_GRID).regions.filter((r) => r.effect);
  const layers = new Map(
    packLayers(Object.fromEntries(looks.map((r) => [r.id, r]))).map((r) => [r.id, r.layer])
  );
  return (regions as Region[]).map((r) =>
    layers.has(r.id) ? { ...r, layer: layers.get(r.id) } : r
  );
}
/** The DJ changed the generated show. */
const edited = (generated: GeneratedShow, now: unknown[]) =>
  now.length > 0 && canonical(packed(generated.regions.map(asStored))) !== canonical(packed(now));

/** The song has a generated show the DJ has neither edited nor approved. */
const untouched = (songId: string, generated: GeneratedShow | undefined, now: unknown[]) =>
  !!generated &&
  now.length > 0 &&
  repo!.getSongSettings(songId)?.review !== "approved" &&
  !edited(generated, now);

/** The effects of a show, each once (linked copies carry none of their own). */
const effectsOf = (regions: unknown[]) =>
  new Set(
    regions
      .map((r) => (r as { effect?: { fxName?: string } }).effect?.fxName)
      .filter((n): n is string => !!n && n !== "Solid")
  );

/**
 * What the DJ thinks of each effect: +1 for each song they added it to (or used it in a show
 * made by hand), -1 for each generated show they took it out of.
 */
function djTaste(generated: Generated): Record<string, number> {
  const taste: Record<string, number> = {};
  const add = (name: string, n: number) => (taste[name] = (taste[name] ?? 0) + n);
  const pairs = ((repo!.getAppData("showCorrections") ?? []) as Correction[]).map((c) => ({
    made: c.generated as unknown[],
    kept: c.edited as unknown[]
  }));
  for (const songId of Object.keys(repo!.countRegionsBySong())) {
    const now = repo!.listRegions(songId);
    if (!generated[songId]) pairs.push({ made: [], kept: now });
    else if (edited(generated[songId], now))
      pairs.push({ made: generated[songId].regions, kept: now });
  }
  for (const { made, kept } of pairs) {
    const before = effectsOf(made);
    const after = effectsOf(kept);
    for (const name of after) if (!before.has(name)) add(name, 1);
    for (const name of before) if (!after.has(name)) add(name, -1);
  }
  return taste;
}

/** The generator's kind of part for what the music does there, for regions the DJ did not name. */
const PART_OF: Record<string, string> = {
  drop: "Drop",
  build: "Build",
  break: "Break",
  calm: "Break"
};

/** What an approved song plays where, as "Build|effect": by its regions' names, else by the music there. */
function approvedLooks(songId: string): Set<string> {
  const looks = new Set<string>();
  const unnamed = new Set<string>();
  for (const r of repo!.listRegions(songId)) {
    if (!("effect" in r) || r.hidden || !r.effect.fxName || r.effect.fxName === "Solid") continue;
    // "Drop: Rope", or "4 Drop" from the arrangement
    const kind = (r.label ?? "").split(":")[0].replace(/^\d+ /, "");
    if (!kind || /^Region\b/.test(kind)) unnamed.add(r.effect.fxName);
    else looks.add(`${kind}|${r.effect.fxName}`);
  }
  const example = repo!.getSongData("showExamples", songId) as ShowExample | null;
  for (const { kind, look } of example?.regions ?? [])
    if (PART_OF[kind] && unnamed.has(look.effect)) looks.add(`${PART_OF[kind]}|${look.effect}`);
  return looks;
}

/** A generated show and the DJ's version of it, kept when a new show replaces both. */
interface Correction {
  songId: string;
  at: string;
  generated: unknown[];
  edited: unknown[];
}

const [dbPath, command, file] = process.argv.slice(2);
const repo = SqliteTimelineRepository.tryOpen(dbPath);
if (!repo) throw new Error(`Cannot open ${dbPath}`);
const allGenerated = (): Generated =>
  Object.fromEntries(
    (repo.listSongData("generatedShows") as [string, GeneratedShow][]).map(([id, show]) => [
      id,
      showBehind(show, repo.listRegions(id))
    ])
  );

if (command === "devices") {
  // the stage's first strip is the one the app reads effect numbers by (LedService.showDevice)
  const stages = StagesSchema.safeParse(repo.getAppData("stages")).data;
  const stage = stages?.stages.find((s) => s.id === stages.activeId) ?? stages?.stages[0];
  const devices = repo.listDevices();
  const onStage = (stage?.deviceIds ?? []).flatMap((id) => devices.filter((d) => d.id === id));
  console.log(JSON.stringify([...new Set([...onStage, ...devices])]));
} else if (command === "used") {
  // effect name -> how many other songs' shows use it (linked copies carry no effect of their own)
  const songId = file;
  const used: Record<string, number> = {};
  /** The look each song opens with: every song gets an intro of its own. */
  const intros: Record<string, number> = {};
  /** How many other songs play an effect with these very sliders. */
  const settings: Record<string, number> = {};
  /** "Build|effect" -> how many other songs play it in that kind of part. */
  const jobs: Record<string, number> = {};
  /** The same in the songs the DJ approved: looks to learn from, not used up. */
  const approved: Record<string, number> = {};
  for (const other of Object.keys(repo.countRegionsBySong())) {
    if (other === songId) continue;
    const opening = repo
      .listRegions(other)
      .filter((r) => !r.layer && !r.hidden)
      .sort((a, b) => a.startMs - b.startMs)[0];
    const first = opening && "effect" in opening ? opening.effect.fxName : undefined;
    if (first) intros[first] = (intros[first] ?? 0) + 1;
    if (repo.getSongSettings(other)?.review === "approved") {
      for (const look of approvedLooks(other)) approved[look] = (approved[look] ?? 0) + 1;
      continue;
    }
    const names = new Set(
      repo.listRegions(other).map((r) => ("effect" in r ? r.effect.fxName : undefined))
    );
    for (const name of names) if (name) used[name] = (used[name] ?? 0) + 1;
    const looks = new Set(
      repo.listRegions(other).map((r) => {
        if (!("effect" in r) || !r.effect.fxName) return "";
        const { fxName, ix, c1, c2, c3 } = r.effect;
        return `${fxName}|${ix} ${c1} ${c2} ${c3}`;
      })
    );
    for (const look of looks) if (look) settings[look] = (settings[look] ?? 0) + 1;
    const kinds = new Set(
      repo.listRegions(other).map((r) => {
        if (!("effect" in r) || !r.effect.fxName || !r.label?.includes(":")) return "";
        return `${r.label.split(":")[0]}|${r.effect.fxName}`;
      })
    );
    for (const kind of kinds) if (kind) jobs[kind] = (jobs[kind] ?? 0) + 1;
  }
  const palettes: Record<string, number> = {};
  for (const { songId: other, palette } of repo.listSongSettings())
    if (other !== songId && palette) {
      const key = JSON.stringify(palette);
      palettes[key] = (palettes[key] ?? 0) + 1;
    }
  const generated = allGenerated();
  const taste = djTaste(generated);
  // the songs generated last (a playlist's batch): least-used counts alone let one batch
  // reuse the same rarely used effects song after song, so these are avoided first
  const recent: Record<string, number> = {};
  const last = Object.entries(generated)
    .filter(([other]) => other !== songId)
    .sort(([, x], [, y]) => (y.at > x.at ? 1 : -1));
  // the song just before weighs 1, the one before it 1/2, then 1/3, ...: the nearest avoided most
  const recentSongs = last
    .map(([other]) => [...effectsOf(repo.listRegions(other))])
    .filter((names) => names.length) // an arrangement in plain colors has none
    .slice(0, RECENT_SONGS);
  if (again) {
    const mine = new Set(effectsOf(repo.listRegions(songId)));
    // also those of a show taken back with Ctrl+Z
    const stored = repo.getSongData("generatedShows", songId) as GeneratedShow | null;
    for (const name of [...effectsOf(stored?.regions ?? []), ...(stored?.takes ?? []).flat()])
      mine.add(name);
    recentSongs.unshift([...mine]);
  }
  recentSongs.forEach((names, i) => {
    for (const name of names) recent[name] = (recent[name] ?? 0) + 1 / (i + 1);
  });
  // without the parts LEDroom picked for the DJ: those say nothing about their taste
  const picks = Object.fromEntries(
    (repo.listSongData("versionPicks") as [string, { auto?: boolean }[]][]).map(([id, all]) => [
      id,
      all.filter((p) => !p.auto)
    ])
  );
  const parts = arranged
    ? played(repo.listRegions(songId))
        .filter((r) => !r.layer && !r.hidden)
        .map(({ startMs, endMs, label }) => ({ startMs, endMs, label: label ?? "" }))
    : undefined;
  console.log(
    JSON.stringify({
      parts,
      effects: used,
      intros,
      palettes,
      taste,
      recent,
      recentSongs,
      settings,
      jobs,
      approved,
      picks
    })
  );
} else if (command === "untouched") {
  const generated = allGenerated();
  const songs = Object.keys(repo.countRegionsBySong());
  console.log(
    JSON.stringify(songs.filter((id) => untouched(id, generated[id], repo.listRegions(id))))
  );
} else if (command === "shows") {
  const generated = allGenerated();
  const shows = Object.keys(repo.countRegionsBySong()).map((songId) => {
    const regions = repo.listRegions(songId);
    const made = generated[songId];
    const by = !made
      ? "Made by the DJ"
      : `Generated ${made.at.slice(0, 10)}${edited(made, regions) ? ", edited by the DJ" : ""}`;
    return { songId, regions, reasons: made?.reasons ?? [], by };
  });
  fs.writeFileSync(file, JSON.stringify(shows));
} else if (command === "backup") {
  // named as a backup only once it is whole: a full disk or a stop leaves half of one
  const part = `${file}.part`;
  fs.rmSync(part, { force: true });
  new Database(dbPath, { readonly: true }).prepare("VACUUM INTO ?").run(part);
  fs.renameSync(part, file);
} else if (command === "marks") {
  const marks = file
    ? { [file]: repo.getSongData("offMarks", file) ?? [] }
    : Object.fromEntries(repo.listSongData("offMarks"));
  console.log(JSON.stringify(marks, null, 2));
} else if (command === "write") {
  const show = JSON.parse(fs.readFileSync(file, "utf8"));
  const breaks = ruleBreaks(show.regions);
  if (breaks.length)
    throw new Error(`Not written, the show breaks the region rules:\n${breaks.join("\n")}`);
  const ifEmpty = process.argv.includes("--if-empty");
  const ifUntouched = process.argv.includes("--if-untouched");
  // one transaction: the DJ may have started a show, or another run kept its own, meanwhile
  const saved = repo.inTransaction(() => {
    const before = repo.listRegions(show.songId);
    if (ifEmpty && before.length) return null;
    const stored = (repo.getSongData("generatedShows", show.songId) ?? undefined) as
      GeneratedShow | undefined;
    // the DJ may have cut an arrangement up until it looks like none of the generator's
    const last = stored && (arranged ? stored : showBehind(stored, before));
    if (arranged && !(last && before.length && played(before).every((r) => r.effect.fx === 0)))
      return null;
    if (ifUntouched && !untouched(show.songId, last, before)) return null;
    if (again && before.length && !last) return null; // made by hand: all of it is the DJ's
    if (before.length && !ifEmpty && (!last || edited(last, before))) {
      // the DJ's edits are what the generator learns from: kept before they are replaced
      const corrections = (repo.getAppData("showCorrections") ?? []) as Correction[];
      corrections.push({
        songId: show.songId,
        at: new Date().toISOString(),
        generated: last?.regions ?? [], // none: the DJ made the show by hand
        edited: before
      });
      repo.saveAppData("showCorrections", corrections);
      console.log(`${show.songId}: the DJ's show kept in showCorrections`);
    }
    const settings = repo.getSongSettings(show.songId);
    // colors the DJ picked before the show came: it is made in them
    const picked = ifEmpty || !last || !!(last.design as { djColors?: true } | undefined)?.djColors;
    if ((picked || again || arranged) && settings?.palette) {
      const looks = (show.regions as Region[]).filter((r) => r.effect);
      const colored = recolorRegions(
        Object.fromEntries(looks.map((r) => [r.id, r])),
        show.palette,
        settings.palette
      );
      show.regions = (show.regions as Region[]).map((r) => colored[r.id] ?? r);
      show.palette = settings.palette;
      if (picked) show.design = { ...show.design, djColors: true }; // the next show is made in them too
    }
    let written = show.regions as Region[];
    if (again && last) {
      const now = played(before);
      const picks = (repo.getSongData("versionPicks", show.songId) ?? []) as VersionPick[];
      const liked = picks.filter((p) => p.picked === "now" && !p.auto).map((p) => p.regionId);
      const asMade = played(packed(last.regions.map(asStored)));
      const mine = djSpans(asMade, played(packed(before)), new Set(liked), canonical);
      const marks = (repo.getSongData("offMarks", show.songId) ?? []) as OffMark[];
      const off = marks.flatMap((m) => m.regions.filter((r) => r.layer === 1).map((r) => r.id));
      const spans = marked ? unmarkedSpans(now, new Set(off)) : mine;
      if (marked && !now.some((r) => off.includes(r.id))) return null; // dealt with already
      if (spans.length) {
        const { kept, fresh } = keepSpans(now, played(written), spans, tempoBeside(file));
        written = [...fresh, ...kept].map((f) => f.region);
        const broken = ruleBreaks(written);
        if (broken.length)
          throw new Error(
            `Not written, the DJ's parts don't fit the new show:\n${broken.join("\n")}`
          );
        // without the DJ's parts: they still count as theirs next time
        const own = ({ region: r }: { region: Region }) =>
          !mine.some(([from, to]) => r.startMs < to && r.endMs > from);
        const reasonOf = new Map(last.regions.map((r, i) => [(r as Region).id, last.reasons?.[i]]));
        const old = kept.filter(own);
        show.regions = [...fresh, ...old].map((f) => f.region);
        show.reasons = [
          ...fresh.map((f) => show.reasons?.[f.from] ?? null),
          ...old.map((f) => reasonOf.get(now[f.from].id) ?? null)
        ];
        console.log(`${show.songId}: ${spans.length} stretches kept`);
      }
    }
    // kept for the show log: the generator's version next to what the DJ makes of it
    const made: GeneratedShow = {
      at: new Date().toISOString(),
      regions: show.regions,
      reasons: show.reasons,
      design: show.design,
      ...(again &&
        stored && {
          // also of the one taken back, if the last was: the DJ didn't want it
          takes: [effectsOf(before), ...(stored === last ? [] : [effectsOf(stored.regions)])]
            .map((names) => [...names])
            .concat(stored.takes ?? [])
            .slice(0, TAKES),
          earlier: [stored, ...(stored.earlier ?? [])]
            .slice(0, TAKES)
            .map(({ at, regions, reasons, design }) => ({ at, regions, reasons, design }))
        })
    };
    repo.saveSongData("generatedShows", show.songId, made);
    const doubts = ((show.doubts ?? []) as string[]).filter((d) => d.startsWith("arrangement "));
    repo.saveSongData("showDoubts", show.songId, doubts.length ? doubts : null);
    // a review was of the show this one replaces
    repo.saveSongSettings({
      ...settings,
      songId: show.songId,
      palette: show.palette,
      review: null,
      arrangementOk: false
    });
    return { before, after: repo.replaceRegions(show.songId, written) };
  });
  console.log(
    saved
      ? `${show.songId}: ${saved.before.length} regions replaced by ${saved.after.length}`
      : `${show.songId}: not written, ${marked ? "no part of the show is marked as off" : "the song has a show of the DJ's"}`
  );
} else {
  throw new Error(`Unknown command ${command}`);
}
