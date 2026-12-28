import type sqlite3 from "@journeyapps/sqlcipher";
import { randomInt, randomUUID } from "crypto";

/** The rekordbox folder the sets are mirrored into; nothing outside it is touched. */
export const SYNC_FOLDER = "LedRoom Sets";

export interface SyncSet {
  id: string;
  name: string;
  trackIds: string[];
  /** The rekordbox playlist this set was last written to, null before the first sync. */
  playlistId: string | null;
}

export interface SyncResult {
  /** False when rekordbox already matched: nothing was written. */
  changed: boolean;
  /** Set id → its rekordbox playlist id. */
  playlistIds: Record<string, string>;
  /** Set track ids not (or no longer) in the collection, left out. */
  skipped: string[];
}

export interface FolderPlaylist {
  id: string;
  name: string;
  trackIds: string[];
}

export const run = (db: sqlite3.Database, sql: string, params: unknown[] = []) =>
  new Promise<void>((res, rej) => db.run(sql, params, (e) => (e ? rej(e) : res())));
export const get = <T>(db: sqlite3.Database, sql: string, params: unknown[] = []) =>
  new Promise<T | undefined>((res, rej) =>
    db.get(sql, params, (e, row) => (e ? rej(e) : res(row as T | undefined)))
  );
export const all = <T>(db: sqlite3.Database, sql: string, params: unknown[] = []) =>
  new Promise<T[]>((res, rej) => db.all(sql, params, (e, rows) => (e ? rej(e) : res(rows as T[]))));

/** rekordbox's own timestamp format: UTC with milliseconds and an explicit offset. */
export const now = () => new Date().toISOString().replace("T", " ").replace("Z", " +00:00");

const FOLDER_SQL = `SELECT ID FROM djmdPlaylist
  WHERE ParentID = 'root' AND Attribute = 1 AND Name = ? AND rb_local_deleted = 0
  ORDER BY Seq LIMIT 1`;
/** Everything in a folder: playlists (Attribute 0), folders and smart playlists share one order. */
const CHILDREN_SQL = `SELECT ID, Name, Seq, Attribute FROM djmdPlaylist
  WHERE ParentID = ? AND rb_local_deleted = 0 ORDER BY Seq`;
const TRACKS_SQL = `SELECT ContentID FROM djmdSongPlaylist
  WHERE PlaylistID = ? AND rb_local_deleted = 0 ORDER BY TrackNo`;
/** The sync bookkeeping columns, as rekordbox fills them for a local change. */
const SYNC_COLUMNS =
  "rb_data_status, rb_local_data_status, rb_local_deleted, rb_local_synced, usn, rb_local_usn, created_at, updated_at";
const SYNC_VALUES = "0, 0, 0, 0, NULL, ?, ?, ?";

/** The playlists in the LedRoom Sets folder with their tracks, in rekordbox's order. */
export async function readSyncFolder(db: sqlite3.Database): Promise<FolderPlaylist[]> {
  const folder = await get<{ ID: string }>(db, FOLDER_SQL, [SYNC_FOLDER]);
  if (!folder) return [];
  const children = (
    await all<{ ID: string; Name: string; Attribute: number }>(db, CHILDREN_SQL, [folder.ID])
  ).filter((c) => c.Attribute === 0);
  return Promise.all(
    children.map(async (c) => ({
      id: c.ID,
      name: c.Name,
      trackIds: (await all<{ ContentID: string }>(db, TRACKS_SQL, [c.ID])).map((t) => t.ContentID)
    }))
  );
}

/**
 * Whether the folder already mirrors `sets` (same playlists, names, order and the
 * tracks still in the collection) and none of the `removed` playlists is left: a read-only
 * check, safe while rekordbox is open. The DJ's own playlists in the folder don't count.
 */
export async function syncFolderMatches(
  db: sqlite3.Database,
  sets: SyncSet[],
  removed: string[]
): Promise<boolean> {
  const ours = new Set([...removed, ...sets.map((s) => s.playlistId)]);
  const folder = (await readSyncFolder(db)).filter((p) => ours.has(p.id));
  if (folder.length !== sets.length) return false;
  const inCollection = await collectionIds(
    db,
    sets.flatMap((s) => s.trackIds)
  );
  return sets.every((set, i) => {
    const p = folder[i];
    const tracks = set.trackIds.filter((id) => inCollection.has(id));
    return (
      p.id === set.playlistId &&
      p.name === set.name &&
      p.trackIds.length === tracks.length &&
      p.trackIds.every((t, j) => t === tracks[j])
    );
  });
}

export const sameTracks = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Sets whose rekordbox playlist was edited there since the last sync, with the playlist's
 * tracks to take over: rekordbox has priority, even over edits made to the set in the app
 * meanwhile. `synced` is set id → the tracks the playlist held after the last sync; a set
 * without one (synced before this was kept) counts its own tracks as synced. Tracks deleted
 * from the collection (which takes them out of the playlists too) are no edit: `inCollection`
 * covers the ids of all three lists.
 */
export function rekordboxEdits(
  sets: SyncSet[],
  folder: FolderPlaylist[],
  synced: Record<string, string[]>,
  inCollection: Set<string>
): Record<string, string[]> {
  const playlists = new Map(folder.map((p) => [p.id, p]));
  const edits: Record<string, string[]> = {};
  for (const set of sets) {
    const playlist = set.playlistId ? playlists.get(set.playlistId) : undefined;
    if (!playlist) continue; // deleted in rekordbox: the sync makes it again
    const app = set.trackIds.filter((id) => inCollection.has(id));
    const last = synced[set.id]?.filter((id) => inCollection.has(id)) ?? app;
    const tracks = playlist.trackIds.filter((id) => inCollection.has(id));
    if (!sameTracks(tracks, last)) edits[set.id] = tracks;
  }
  return edits;
}

/**
 * A playlist's tracks for the set, with the set's tracks this library never had (nor could show
 * in rekordbox) kept behind the ones they followed. `synced` as in rekordboxEdits: a track in it
 * was here and is deleted.
 */
export function withNeverHere(
  tracks: string[],
  set: string[],
  inCollection: Set<string>,
  synced: string[] | undefined
): string[] {
  const all = [...tracks];
  for (const [i, id] of set.entries()) {
    if (inCollection.has(id) || !synced || synced.includes(id)) continue;
    const before = set.slice(0, i).findLast((t) => all.includes(t));
    all.splice(before === undefined ? 0 : all.lastIndexOf(before) + 1, 0, id);
  }
  return all;
}

/** Which of these track ids are in the collection (any track not deleted, streaming ones too). */
export async function collectionIds(db: sqlite3.Database, ids: string[]): Promise<Set<string>> {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return new Set();
  const rows = await all<{ ID: string }>(
    db,
    `SELECT ID FROM djmdContent WHERE rb_local_deleted = 0 AND ID IN (${wanted.map(() => "?").join(",")})`,
    wanted
  );
  return new Set(rows.map((r) => r.ID));
}

/** A random decimal ID, as rekordbox gives playlists, not yet used in the table. */
async function newId(db: sqlite3.Database, table: string): Promise<string> {
  for (;;) {
    const id = String(randomInt(1, 2 ** 32 - 1));
    if (!(await get(db, `SELECT 1 FROM ${table} WHERE ID = ?`, [id]))) return id;
  }
}

/**
 * Makes the LedRoom Sets folder mirror `sets`, in their order: one playlist per set,
 * its tracks cleared and added again when they differ (so no duplicates, nothing left
 * over), the `removed` playlists (of deleted sets) deleted. Playlists and folders the DJ put
 * into the folder stay, after the sets. One transaction: all or nothing. Rows are
 * written the way rekordbox writes them (checked against its own on 2026-12-08): every
 * changed row takes the next value of agentRegistry's localUpdateCount as rb_local_usn,
 * deletes are real DELETEs that bump the counter once per playlist. `saveIds` gets the playlist
 * ids before the commit: if they cannot be saved, nothing is written, as the next sync would
 * make the new playlists again.
 */
export async function writeSyncFolder(
  db: sqlite3.Database,
  sets: SyncSet[],
  removed: string[],
  saveIds: (playlistIds: Record<string, string>) => void = () => undefined
): Promise<SyncResult> {
  await run(db, "BEGIN IMMEDIATE");
  try {
    const counter = await get<{ int_1: number }>(
      db,
      "SELECT int_1 FROM agentRegistry WHERE registry_id = 'localUpdateCount'"
    );
    if (typeof counter?.int_1 !== "number")
      throw new Error("Not a rekordbox library (no localUpdateCount)");
    let usn = counter.int_1;
    const nextUsn = () => ++usn;
    const t = now();

    let folderId = (await get<{ ID: string }>(db, FOLDER_SQL, [SYNC_FOLDER]))?.ID;
    if (!folderId && sets.length) {
      folderId = await newId(db, "djmdPlaylist");
      const { seq } = (await get<{ seq: number }>(
        db,
        "SELECT COALESCE(MAX(Seq), 0) AS seq FROM djmdPlaylist WHERE ParentID = 'root' AND rb_local_deleted = 0"
      ))!;
      await run(
        db,
        `INSERT INTO djmdPlaylist (ID, Seq, Name, ImagePath, Attribute, ParentID, SmartList, UUID, ${SYNC_COLUMNS})
         VALUES (?, ?, ?, NULL, 1, 'root', NULL, ?, ${SYNC_VALUES})`,
        [folderId, seq + 1, SYNC_FOLDER, randomUUID(), nextUsn(), t, t]
      );
    }

    const playlistIds: Record<string, string> = {};
    const skipped: string[] = [];
    if (folderId) {
      const children = new Map(
        (await all<{ ID: string; Name: string; Seq: number }>(db, CHILDREN_SQL, [folderId])).map(
          (c) => [c.ID, c] as const
        )
      );
      const inCollection = await collectionIds(
        db,
        sets.flatMap((s) => s.trackIds)
      );
      // none found: a wrong or fresh master.db, which would empty every playlist
      if (!inCollection.size && sets.some((s) => s.trackIds.length))
        throw new Error("None of the set tracks are in this rekordbox collection");

      for (const [i, set] of sets.entries()) {
        const seq = i + 1;
        const tracks = set.trackIds.filter((id) => inCollection.has(id));
        skipped.push(...set.trackIds.filter((id) => !inCollection.has(id)));
        const existing = set.playlistId ? children.get(set.playlistId) : undefined;
        let id: string;
        if (existing) {
          id = existing.ID;
          children.delete(id);
          if (existing.Name !== set.name || existing.Seq !== seq) {
            await run(
              db,
              "UPDATE djmdPlaylist SET Name = ?, Seq = ?, rb_local_usn = ?, updated_at = ? WHERE ID = ?",
              [set.name, seq, nextUsn(), t, id]
            );
          }
        } else {
          id = await newId(db, "djmdPlaylist");
          const uuid = randomUUID();
          await run(
            db,
            `INSERT INTO djmdPlaylist (ID, Seq, Name, ImagePath, Attribute, ParentID, SmartList, UUID, ${SYNC_COLUMNS})
             VALUES (?, ?, ?, NULL, 0, ?, NULL, ?, ${SYNC_VALUES})`,
            [id, seq, set.name, folderId, uuid, nextUsn(), t, t]
          );
          // rekordbox adds this row with every new playlist
          await run(
            db,
            `INSERT INTO djmdCloudFilterPlaylist (ID, PlaylistUUID, Seq, ParentID, UUID, ${SYNC_COLUMNS})
             VALUES (?, ?, 0, NULL, ?, ${SYNC_VALUES})`,
            [await newId(db, "djmdCloudFilterPlaylist"), uuid, randomUUID(), nextUsn(), t, t]
          );
        }
        playlistIds[set.id] = id;

        const current = (await all<{ ContentID: string }>(db, TRACKS_SQL, [id])).map(
          (r) => r.ContentID
        );
        if (current.length === tracks.length && current.every((c, j) => c === tracks[j])) continue;
        await run(db, "DELETE FROM djmdSongPlaylist WHERE PlaylistID = ?", [id]);
        for (const [j, contentId] of tracks.entries()) {
          await run(
            db,
            `INSERT INTO djmdSongPlaylist (ID, PlaylistID, ContentID, TrackNo, UUID, ${SYNC_COLUMNS})
             VALUES (?, ?, ?, ?, ?, ${SYNC_VALUES})`,
            [randomUUID(), id, contentId, j + 1, randomUUID(), nextUsn(), t, t]
          );
        }
        await run(db, "UPDATE djmdPlaylist SET rb_local_usn = ?, updated_at = ? WHERE ID = ?", [
          nextUsn(),
          t,
          id
        ]);
      }

      // playlists of sets deleted in the app (rekordbox leaves the cloud filter row too)
      const gone = removed.filter((id) => children.delete(id));
      for (const id of gone) {
        await run(db, "DELETE FROM djmdSongPlaylist WHERE PlaylistID = ?", [id]);
        await run(db, "DELETE FROM djmdPlaylist WHERE ID = ?", [id]);
        nextUsn();
      }
      // what is left is the DJ's own: only its place moves, behind the sets
      let place = sets.length;
      for (const own of children.values()) {
        place++;
        if (own.Seq === place) continue;
        await run(
          db,
          "UPDATE djmdPlaylist SET Seq = ?, rb_local_usn = ?, updated_at = ? WHERE ID = ?",
          [place, nextUsn(), t, own.ID]
        );
      }
    }

    if (usn === counter.int_1) {
      await run(db, "ROLLBACK");
      return { changed: false, playlistIds, skipped };
    }
    await run(db, "UPDATE agentRegistry SET int_1 = ? WHERE registry_id = 'localUpdateCount'", [
      usn
    ]);
    saveIds(playlistIds);
    await run(db, "COMMIT");
    return { changed: true, playlistIds, skipped };
  } catch (error) {
    await run(db, "ROLLBACK").catch(() => undefined);
    throw error;
  }
}
