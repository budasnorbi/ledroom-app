import { Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import { TRPCError } from "@trpc/server";
import { mapInBatches } from "../rekordbox-db/rekordbox-db.repository";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { TimelineRepository } from "../led/timeline.repository";
import { pluginEnabled } from "../plugins/plugins";
import { toCamelot } from "./camelot";
import { trackEnergy } from "./energy";
import { mixPoints } from "./mix-points";
import { PHASE_PLAYLISTS, PHASES, type LibraryTrack, type Phase } from "./set-builder.schemas";

/**
 * The rekordbox collection as the set builder sees it (key on the Camelot wheel,
 * MIK energy, phase playlists), cached until refreshed: reading it opens the
 * encrypted database, too slow for every request.
 */
@Injectable()
export class SetBuilderService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SetBuilderService.name);
  private library: Promise<LibraryTrack[]> | null = null;
  /** The master.db `library` was read from. */
  private readFrom: string | null = null;

  /** `store` optional: tests run without the app DB. */
  constructor(
    private readonly rekordbox: RekordboxDBService,
    private readonly store?: TimelineRepository
  ) {}

  /** Read the library in the background at start, so the Set Builder opens without waiting. */
  onApplicationBootstrap() {
    void this.getLibrary().catch(() => undefined); // logged in getLibrary; retried on first use
  }

  getLibrary(): Promise<LibraryTrack[]> {
    // another rekordbox folder picked, or the saved one loaded after the first read at start
    const source = this.rekordbox.databasePath;
    if (!this.library || this.readFrom !== source) {
      this.readFrom = source;
      const loading: Promise<LibraryTrack[]> = this.load().catch((error) => {
        if (this.library === loading) this.library = null; // the next call tries again (not a newer refresh)
        this.logger.error(`Reading the rekordbox library failed: ${(error as Error).message}`);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "The rekordbox library could not be read",
          cause: error
        });
      });
      this.library = loading;
    }
    return this.library;
  }

  refresh(): Promise<LibraryTrack[]> {
    this.library = null;
    return this.getLibrary();
  }

  private async load(): Promise<LibraryTrack[]> {
    const [rows, members, cues] = await Promise.all([
      this.rekordbox.getLibrary(),
      pluginEnabled(this.store, "set-phases")
        ? this.rekordbox.getPlaylistMembers(Object.values(PHASE_PLAYLISTS))
        : [],
      this.rekordbox.getAllHotCueTimes()
    ]);
    const phaseByName = new Map(
      (Object.entries(PHASE_PLAYLISTS) as [Phase, string][]).map(([phase, name]) => [
        name.toLowerCase(),
        phase
      ])
    );
    const phases = new Map<string, Set<Phase>>();
    for (const m of members) {
      const phase = phaseByName.get(m.Name.toLowerCase());
      if (!phase) continue;
      let set = phases.get(m.ContentID);
      if (!set) phases.set(m.ContentID, (set = new Set()));
      set.add(phase);
    }
    return mapInBatches(rows, (r) => ({
      id: r.ID,
      title: r.Title ?? "",
      artist: r.Artist,
      genre: r.Genre,
      bpm: r.BPM,
      key: r.KeyName,
      camelot: toCamelot(r.KeyName),
      energy: trackEnergy(r.Commnt, r.Label),
      phases: PHASES.filter((p) => phases.get(r.ID)?.has(p)),
      lengthS: r.Length,
      mix: mixPoints(cues.get(r.ID) ?? [], r.Length),
      rating: r.Rating,
      filePath: r.FolderPath,
      url: r.url,
      imageUrl: r.imageUrl
    }));
  }
}
