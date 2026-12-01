import { Injectable } from "@nestjs/common";
import { app } from "electron";
import fs from "fs";
import path from "path";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import {
  buildRekordboxXml,
  isMemoryCue,
  unsupportedCue,
  type XmlPlaylist,
  type XmlTrack
} from "./rekordbox-xml";
import type { DjSet } from "./set-builder.schemas";
import { SetRepository } from "./set.repository";
import { SetBuilderService } from "./set-builder.service";
import { mixOutPoint, transitionSide } from "./transition-plan";

/** The folder the sets go in, in rekordbox's "rekordbox xml" tree. */
export const XML_FOLDER = "ledroom sets";

export interface XmlExportResult {
  filePath: string;
  sets: number;
  tracks: number;
  /** Tracks that got a new memory cue for the next track. */
  cuesAdded: number;
  /** Tracks left out (their cues would not survive the import), with why. */
  skipped: { title: string; reason: string }[];
}

/** Where the export goes: one file, so rekordbox keeps pointing at it. */
export function defaultXmlPath(): string {
  // tests write elsewhere
  if (process.env.LEDROOM_REKORDBOX_XML) return process.env.LEDROOM_REKORDBOX_XML;
  let documents = process.cwd();
  try {
    documents = app.getPath("documents");
  } catch {
    // not running under Electron
  }
  return path.join(documents, "ledroom", "ledroom-sets.xml");
}

/**
 * Writes every set as a rekordbox XML playlist. Each track followed by another
 * in a set gets a memory cue "NEXT" where that one comes in (the downbeat of its
 * last hot cue, as the transition pre-listen plays it). Nothing in rekordbox
 * changes until the DJ imports the file there.
 */
@Injectable()
export class SetXmlExportService {
  constructor(
    private readonly rekordbox: RekordboxDBService,
    private readonly setBuilder: SetBuilderService,
    private readonly sets: SetRepository
  ) {}

  async export(filePath = defaultXmlPath()): Promise<XmlExportResult> {
    const sets = this.sets
      .list()
      .map((s) => this.sets.get(s.id))
      .filter((s): s is DjSet => !!s && s.trackIds.length > 0);
    const ids = [...new Set(sets.flatMap((s) => s.trackIds))];
    const followed = new Set(sets.flatMap((s) => s.trackIds.slice(0, -1)));
    const [rows, cues, library] = await Promise.all([
      this.rekordbox.getXmlTrackRows(ids),
      this.rekordbox.getFullCueRows(ids),
      this.setBuilder.getLibrary()
    ]);
    const libraryById = new Map(library.map((t) => [t.id, t] as const));
    const cuesOf = new Map<string, typeof cues>();
    for (const c of cues) {
      if (!cuesOf.has(c.ContentID)) cuesOf.set(c.ContentID, []);
      cuesOf.get(c.ContentID)!.push(c);
    }

    const skipped: XmlExportResult["skipped"] = [];
    const tracks: XmlTrack[] = [];
    for (const row of rows) {
      const trackCues = cuesOf.get(row.ID) ?? [];
      const problem = unsupportedCue(trackCues);
      if (problem) {
        skipped.push({ title: row.Title ?? row.FolderPath, reason: `it has ${problem}` });
        continue;
      }
      const grid = await this.rekordbox.getBeatGrid(row.AnalysisDataPath);
      const beats = grid?.beats.length ? grid.beats : null;
      const lib = libraryById.get(row.ID);
      let nextCueS: number | null = null;
      if (followed.has(row.ID) && lib?.lengthS) {
        nextCueS = mixOutPoint(
          transitionSide(lib, beats ? { encoderDelayMs: 0, beatGrid: { beats } } : null)
        );
      }
      tracks.push({ row, beats, cues: trackCues, nextCueS });
    }

    const playlists: XmlPlaylist[] = sets.map((s) => ({ name: s.name, trackIds: s.trackIds }));
    const xml = buildRekordboxXml(tracks, playlists, XML_FOLDER);
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    // whole or not at all: rekordbox may read it any time
    const tmp = `${filePath}.tmp`;
    await fs.promises.writeFile(tmp, xml, "utf8");
    await fs.promises.rename(tmp, filePath);

    return {
      filePath,
      sets: sets.length,
      tracks: tracks.length,
      cuesAdded: tracks.filter(
        (t) =>
          t.nextCueS !== null &&
          !t.cues.some(
            (c) => isMemoryCue(c.Kind) && Math.abs(c.InMsec / 1000 - t.nextCueS!) <= 0.05
          )
      ).length,
      skipped
    };
  }
}
