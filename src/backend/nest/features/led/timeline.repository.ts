import { randomUUID } from "crypto";
import { StoredRegionSchema } from "./led.schemas";
import { RegionInput, SongSettings, StoredRegion, WledDevice, WledDeviceInput } from "./led.types";

/** The show log, the DJ's off marks and the shows as tools/show-gen made them. */
export const SONG_DATA = [
  "showExamples",
  "offMarks",
  "generatedShows",
  "versionPicks",
  "showDoubts"
] as const;
export type SongDataName = (typeof SONG_DATA)[number];

/**
 * Persistence for the user's own region/effect timeline and WLED devices
 * (Rekordbox DB stays read-only). Declared as an abstract class so it doubles
 * as the DI token — services inject it by type, no `@Inject()` parameter
 * decorator needed (which also keeps it compatible with the renderer's
 * TC39-decorator tsconfig).
 */
export abstract class TimelineRepository {
  /** A song's regions as stored: linked children unresolved (see region-links.ts). */
  abstract listRegions(songId: string): StoredRegion[];
  abstract getRegion(id: string): StoredRegion | null;
  /**
   * Insert or replace. Generates an id when missing; returns the stored region
   * (checked by StoredRegionSchema: a child keeps only its placement and parent).
   */
  abstract upsertRegion(region: RegionInput): StoredRegion;
  abstract deleteRegion(id: string): void;
  abstract clearSong(songId: string): void;
  /**
   * Replaces all of a song's regions at once: either every region is stored, or
   * (one of them is invalid) the song keeps the regions it had.
   */
  abstract replaceRegions(songId: string, regions: RegionInput[]): StoredRegion[];
  /** Regions per song id (songs without regions are left out). */
  abstract countRegionsBySong(): Record<string, number>;

  abstract listDevices(): WledDevice[];
  abstract upsertDevice(device: WledDeviceInput): WledDevice;
  abstract deleteDevice(id: string): void;

  /** A song's settings (null: none saved). */
  abstract getSongSettings(songId: string): SongSettings | null;
  abstract listSongSettings(): SongSettings[];
  abstract saveSongSettings(settings: SongSettings): SongSettings;

  /** App-wide data by key (saved looks, stages, the show log); null: none. */
  abstract getAppData(key: string): unknown;
  abstract saveAppData(key: string, data: unknown): void;

  /** App data kept per song, one entry each: a save must not read and write every song's. */
  getSongData(name: SongDataName, songId: string): unknown {
    return this.getAppData(`${name}:${songId}`);
  }
  /** `null` forgets the song's. */
  saveSongData(name: SongDataName, songId: string, data: unknown): void {
    this.saveAppData(`${name}:${songId}`, data);
  }
  /** Every song's by song id, the one saved last at the end. */
  abstract listSongData(name: SongDataName): [songId: string, data: unknown][];

  /**
   * Runs `fn` as one transaction: many writes become one commit (SQLite syncs every
   * commit to disk), and a throw keeps none of them.
   */
  abstract inTransaction<T>(fn: () => T): T;

  /** Whether another program wrote to the database since the last call. */
  abstract changedOutside(): boolean;
}

/** Volatile fallback used until the native sqlite module is installed/rebuilt. */
export class InMemoryTimelineRepository extends TimelineRepository {
  private readonly byId = new Map<string, StoredRegion>();
  private readonly devices = new Map<string, WledDevice>();
  private readonly songs = new Map<string, SongSettings>();
  private readonly appData = new Map<string, unknown>();

  listRegions(songId: string): StoredRegion[] {
    return [...this.byId.values()]
      .filter((r) => r.songId === songId)
      .sort((a, b) => a.startMs - b.startMs);
  }

  getRegion(id: string): StoredRegion | null {
    return this.byId.get(id) ?? null;
  }

  upsertRegion(region: RegionInput): StoredRegion {
    const stored = StoredRegionSchema.parse({ ...region, id: region.id ?? randomUUID() });
    this.byId.set(stored.id, stored);
    return stored;
  }

  deleteRegion(id: string): void {
    this.byId.delete(id);
  }

  clearSong(songId: string): void {
    for (const [id, r] of this.byId) if (r.songId === songId) this.byId.delete(id);
  }

  replaceRegions(songId: string, regions: RegionInput[]): StoredRegion[] {
    // checked before anything is removed
    const stored = regions.map((region) =>
      StoredRegionSchema.parse({ ...region, songId, id: region.id ?? randomUUID() })
    );
    this.clearSong(songId);
    for (const region of stored) this.byId.set(region.id, region);
    return stored;
  }

  countRegionsBySong(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const r of this.byId.values()) counts[r.songId] = (counts[r.songId] ?? 0) + 1;
    return counts;
  }

  listDevices(): WledDevice[] {
    return [...this.devices.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  upsertDevice(device: WledDeviceInput): WledDevice {
    const stored: WledDevice = { ...device, id: device.id ?? randomUUID() };
    this.devices.set(stored.id, stored);
    return stored;
  }

  deleteDevice(id: string): void {
    this.devices.delete(id);
  }

  getSongSettings(songId: string): SongSettings | null {
    return this.songs.get(songId) ?? null;
  }

  listSongSettings(): SongSettings[] {
    return [...this.songs.values()];
  }

  saveSongSettings(settings: SongSettings): SongSettings {
    this.songs.set(settings.songId, settings);
    return settings;
  }

  getAppData(key: string): unknown {
    return this.appData.get(key) ?? null;
  }

  saveAppData(key: string, data: unknown): void {
    this.appData.delete(key); // saved last goes last
    this.appData.set(key, data);
  }

  listSongData(name: SongDataName): [string, unknown][] {
    return [...this.appData]
      .filter(([key, data]) => key.startsWith(`${name}:`) && data !== null)
      .map(([key, data]) => [key.slice(name.length + 1), data]);
  }

  /** Writes are instant in memory: `fn` just runs (a throw keeps what it wrote so far). */
  inTransaction<T>(fn: () => T): T {
    return fn();
  }

  changedOutside(): boolean {
    return false;
  }
}
