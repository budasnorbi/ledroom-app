import { alignToBars, fitAutomation, fitPeriod } from "@backend/nest/features/led/automation";
import { withEffectName } from "@backend/nest/features/led/effect-names";
import { RegionSchema, StripGroupSchema } from "@backend/nest/features/led/led.schemas";
import type { Region, StripGroup } from "@backend/nest/features/led/led.types";
import type { SongGrid } from "@backend/nest/features/led/region-links";
import { bpmOver } from "@backend/nest/features/led/tempo";
import z from "zod";

/**
 * A song's show as a file, for another DJ who has the same song: their library has
 * other song ids, their strips other groups and effect numbers, and their beat grid may
 * sit a little to the side. The file holds no id of the song and nothing of the strips.
 */
const ShowFileSchema = z.object({
  app: z.literal("LEDroom"),
  version: z.literal(1),
  title: z.string(),
  artist: z.string(),
  durationMs: z.number().positive(),
  beatTimesMs: z.array(z.number()),
  /** The strip groups its regions play on: found by name in the other DJ's. */
  groups: z.array(StripGroupSchema),
  regions: z
    .array(RegionSchema.omit({ songId: true }))
    .min(1)
    .refine((regions) => new Set(regions.map((r) => r.id)).size === regions.length)
});
export type ShowFile = z.infer<typeof ShowFileSchema>;

/** Another version of the song when its length differs by more (ms). */
const SAME_LENGTH_MS = 1000;

/** What a show is put on or taken from. */
export interface ShowSong {
  id: string;
  title: string;
  artist: string;
  durationMs: number;
  grid: SongGrid;
}

export function makeShowFile(song: ShowSong, regions: Region[], groups: StripGroup[]): ShowFile {
  const used = new Set(regions.map((r) => r.stripGroup));
  return {
    app: "LEDroom",
    version: 1,
    title: song.title,
    artist: song.artist,
    durationMs: song.durationMs,
    beatTimesMs: song.grid.beatTimesMs,
    groups: groups.filter((g) => used.has(g.id)),
    regions: regions.map(({ songId: _songId, ...region }) => region)
  };
}

/** The show in a file's text; throws what is wrong with it, in words for the user. */
export function readShowFile(text: string): ShowFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This is not a LEDroom show file");
  }
  const { app, version } = (data ?? {}) as { app?: unknown; version?: unknown };
  if (app !== "LEDroom") throw new Error("This is not a LEDroom show file");
  if (version !== 1) throw new Error("This show was made with a newer LEDroom: update yours first");
  const file = ShowFileSchema.safeParse(data);
  if (!file.success) throw new Error("This show file is damaged");
  return file.data;
}

const minutes = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const plain = (title: string) => title.toLowerCase().replace(/\s+/g, " ").trim();

/** Why the show may not fit `song` (null: it is the same song, as far as one can tell). */
export function showMismatch(file: ShowFile, song: ShowSong): string | null {
  if (plain(file.title) !== plain(song.title))
    return `It was made for "${file.title}", this song is "${song.title}".`;
  if (Math.abs(file.durationMs - song.durationMs) > SAME_LENGTH_MS)
    return `It was made for a version ${minutes(file.durationMs)} long, yours is ${minutes(song.durationMs)}.`;
  return null;
}

function nearest(times: readonly number[], ms: number): number {
  return times.reduce((best, t) => (Math.abs(t - ms) < Math.abs(best - ms) ? t : best), times[0]);
}

/**
 * Song time `ms` of the file's grid in this song's: as far from the beat as it was. Only
 * for grids less than a quarter beat apart (another analysis or file format of the same
 * audio); further apart, the time in the audio says more than the grid.
 */
function onGrid(ms: number, from: readonly number[], to: readonly number[]): number {
  if (from.length < 2 || !to.length) return ms;
  const beat = nearest(from, ms);
  const shift = nearest(to, beat) - beat;
  const beatMs = (from[from.length - 1] - from[0]) / (from.length - 1);
  return Math.abs(shift) < beatMs / 4 ? ms + shift : ms;
}

/**
 * The file's regions for `song`, with ids of their own. `effects`: the show strip's effect
 * list (undefined: not known). `missing`: what this DJ's strips don't have.
 */
export function placeShow(
  file: ShowFile,
  song: ShowSong,
  groups: StripGroup[],
  effects: readonly string[] | undefined
): { regions: Region[]; missing: { groups: string[]; effects: string[] } } {
  const { grid, durationMs } = song;
  const missingGroups = new Set<string>();
  const missingEffects = new Set<string>();

  const groupOf = (id: string | undefined): string | undefined => {
    if (!id) return undefined;
    const name = file.groups.find((g) => g.id === id)?.name;
    const own =
      groups.find((g) => g.id === id) ?? groups.find((g) => name && plain(g.name) === plain(name));
    if (!own) missingGroups.add(name ?? "Deleted group");
    return own?.id;
  };

  const placed = file.regions.flatMap((region) => {
    const startMs = Math.max(0, onGrid(region.startMs, file.beatTimesMs, grid.beatTimesMs));
    const wholeEnd = onGrid(region.endMs, file.beatTimesMs, grid.beatTimesMs);
    const endMs = Math.min(durationMs, wholeEnd);
    return endMs > startMs ? [{ region, startMs, endMs, cut: endMs < wholeEnd }] : [];
  });
  const ids = new Map(placed.map((p) => [p.region.id, crypto.randomUUID()]));
  const originals = new Set(placed.flatMap((p) => (p.region.parentId ? [] : [p.region.id])));
  const together = new Map<string, string>();

  const regions = placed.map(({ region, startMs, endMs, cut }): Region => {
    const { groupId, parentId, stripGroup, automation } = region;
    if (groupId && !together.has(groupId)) together.set(groupId, crypto.randomUUID());
    const { fxName } = region.effect;
    if (effects && fxName && !effects.includes(fxName)) missingEffects.add(fxName);
    const effect = effects ? withEffectName(region.effect, effects) : region.effect;
    return {
      ...region,
      id: ids.get(region.id)!,
      songId: song.id,
      startMs,
      endMs,
      groupId: groupId && together.get(groupId),
      // no original here (past the end of this song): on its own then, with the look it has
      parentId: parentId && originals.has(parentId) ? ids.get(parentId) : undefined,
      stripGroup: groupOf(stripGroup),
      automation:
        cut && automation
          ? fitAutomation(automation, region, {
              startMs: region.startMs,
              endMs: region.startMs + endMs - startMs
            })
          : automation,
      effect: alignToBars(
        fitPeriod(effect, endMs - startMs, bpmOver(grid, { startMs, endMs })),
        startMs,
        grid.beatTimesMs,
        grid.firstBarMs
      )
    };
  });
  return { regions, missing: { groups: [...missingGroups], effects: [...missingEffects] } };
}
