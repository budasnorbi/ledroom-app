import type sqlite3 from "@journeyapps/sqlcipher";
import fs from "fs";
import path from "path";
import { rekordboxDbKey } from "../rekordbox-db/rekordbox-db.repository";
import { shareDir } from "../rekordbox-db/rekordbox-paths";
import { all, get, now, run, sameTracks, SYNC_FOLDER } from "../set-builder/rekordbox-playlists";

/** Rows that belong to one song. */
const PER_SONG = [
  "djmdCue",
  "contentCue",
  "contentFile",
  "contentActiveCensor",
  "djmdActiveCensor",
  "djmdMixerParam",
  "djmdSongMyTag"
];
/** Names and lists songs refer to. */
const SHARED = [
  "djmdArtist",
  "djmdAlbum",
  "djmdGenre",
  "djmdKey",
  "djmdLabel",
  "djmdColor",
  "djmdMyTag"
];
const TABLES = [
  ...["djmdContent", "djmdPlaylist", "djmdSongPlaylist", "djmdCloudFilterPlaylist"],
  ...PER_SONG,
  ...SHARED
];
/** rekordbox's own bookkeeping per computer (and its file states): no difference by itself. */
const BOOKKEEPING = /^(rb_|usn$|updated_at$|created_at$)/;
/** A song's columns that are each computer's own; the path is mapped (targetPaths). */
const OWN_SONG_COLUMNS = ["FolderPath", "DJPlayCount", "TrackInfoUpdated", "DeviceID"];
/** What a song's row says about its file: goes with the path, not with the edits. */
const FILE_COLUMNS = [
  "FileNameL",
  "FileNameS",
  "FileType",
  "FileSize",
  "BitRate",
  "BitDepth",
  "SampleRate"
];

/**
 * Songs guests asked for, and their playlist, stay on the computer that got them.
 * shortcut: the default names only; send the names with the library when someone changes them in
 * the Song Requests settings.
 */
export const PARTY_SONG = "FolderPath LIKE '%/PartyRequests/%'";
const PARTY_PLAYLIST = "Attribute = 0 AND Name = 'Party Requests'";

/** So many songs may always be deleted at once. */
const FEW_SONGS = 10;

interface Song {
  ID: string;
  FolderPath: string | null;
  AnalysisDataPath: string | null;
  ImagePath: string | null;
  FileSize: number | null;
}
interface Track {
  ID: string;
  ContentID: string;
  UUID: string;
}
const sameSongs = (a: { ContentID: string }[], b: { ContentID: string }[]) =>
  sameTracks(
    a.map((t) => t.ContentID),
    b.map((t) => t.ContentID)
  );

export interface MergeResult {
  /** Rows written or removed; 0: the library was like the leader's already. */
  changed: number;
  /** Songs of the leader whose file is not on this computer (yet). */
  missing: number;
  /** Both ways: the other's songs left out here until their file is here. */
  held: string[];
  /** Of those: songs this library has too, as an entry of its own. */
  doubles: number;
  /** share folders of songs that stay as they are here. */
  skipped: Set<string>;
  /** Compared only (`files` off): the other's songs in another place than here, as "ID path". */
  apart: string[];
}

function most(counts: Map<string, number>): { to: string; count: number } {
  const [to, count] = [...counts].sort((a, b) => b[1] - a[1])[0];
  return { to, count };
}

/** Folders of the leader → the same ones here, from the songs both libraries have. */
export function folderMap(pairs: [theirs: string, ours: string][]): Map<string, string> {
  const votes = new Map<string, Map<string, number>>();
  for (const [theirs, ours] of pairs) {
    if (theirs === ours) continue;
    const [a, b] = [theirs.split("/"), ours.split("/")];
    // the file name may differ (another copy); at least one folder stays on each side
    if (a.at(-1)?.normalize() !== b.at(-1)?.normalize()) continue;
    while (a.length > 2 && b.length > 2 && a.at(-1)?.normalize() === b.at(-1)?.normalize()) {
      a.pop();
      b.pop();
    }
    const [from, to] = [a.join("/").normalize(), b.join("/")];
    const counts = votes.get(from) ?? new Map<string, number>();
    counts.set(to, (counts.get(to) ?? 0) + 1);
    votes.set(from, counts);
  }
  const best = [...votes]
    .map(([from, counts]) => ({ from, ...most(counts) }))
    .sort((a, b) => b.count - a.count || a.from.length - b.from.length);
  const folders = new Map<string, string>();
  for (const { from, to } of best)
    // one inside a folder more songs speak for: a song was moved on one side only
    if (mapPath(`${from}/`, folders) === null) folders.set(from, to);
  return folders;
}

/** A leader's path on this computer; null when none of its folders is known here. */
export function mapPath(file: string, folders: Map<string, string>): string | null {
  for (let dir = file; dir.includes("/");) {
    dir = dir.slice(0, dir.lastIndexOf("/"));
    const to = folders.get(dir.normalize());
    if (to !== undefined) return to + file.slice(dir.length);
  }
  return null;
}

const quoted = (columns: string[]) => columns.map((c) => `"${c}"`).join(", ");
const of = (row: string, columns: string[]) => columns.map((c) => `${row}."${c}"`).join(", ");

/** The merge of two libraries that both change. */
export interface BothWays {
  /** Whether this library's version counts for what both changed. */
  wins: boolean;
  /** The other's songs left out so far (MergeResult.held): not deleted here. */
  held: string[];
  /** Whether songs whose file is not here are left out. */
  hold: boolean;
  /** share folders with analysis or artwork changed since `base`: here, and by the other. */
  mineFiles: Set<string>;
  theirFiles: Set<string>;
}

export interface MergeOptions {
  /** Takes everything back and only says what it would do. */
  rehearse?: boolean;
  /** False: the open library's paths are another computer's, its files are not looked for. */
  files?: boolean;
  /** Undefined: the leader's version always counts. */
  both?: BothWays;
  /** Of `apart`: those known before, which are no difference. */
  settled?: string[];
  /** Both libraries are this computer's: a path that differs is a song that moved. */
  samePaths?: boolean;
}

/**
 * Brings the open library (`db`: rekordbox must be closed) to what the leader's has: its songs with
 * their cues, tags and artwork, and its playlists. `leader` and `base` are files: the leader's
 * library now, and the version both had last (null: never). What is only here stays, unless it was
 * in `base`: then it was deleted on the leader. The LedRoom Sets folder is each computer's own
 * (RekordboxSyncService), and so are the party requests and the play history. With `both`, what changed only here since
 * `base` stays too, song by song and playlist by playlist; an edit counts over a delete. All in one
 * transaction.
 */
export async function mergeLibrary(
  db: sqlite3.Database,
  leader: string,
  base: string | null,
  options: MergeOptions = {}
): Promise<MergeResult> {
  const key = rekordboxDbKey();
  await run(db, `ATTACH DATABASE ? AS lead KEY '${key}'`, [leader]);
  if (base) await run(db, `ATTACH DATABASE ? AS base KEY '${key}'`, [base]);
  await run(db, "CREATE TEMP TABLE sync_ids (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE)");
  await run(
    db,
    "CREATE TEMP TABLE sync_songs (id TEXT PRIMARY KEY, path TEXT, file TEXT, moved INTEGER, take INTEGER, other INTEGER)"
  );
  await run(db, "CREATE TEMP TABLE sync_playlists (id TEXT PRIMARY KEY)");
  await run(db, "CREATE TEMP TABLE sync_keep (id TEXT PRIMARY KEY)");
  // a rehearsal that writes to the log, though rolled back, would look like an edit in rekordbox
  if (options.rehearse) await run(db, "PRAGMA cache_spill = OFF");
  await run(db, "BEGIN IMMEDIATE");
  try {
    const result = await merge(db, !!base, options);
    await run(db, options.rehearse || !result.changed ? "ROLLBACK" : "COMMIT");
    return result;
  } catch (error) {
    await run(db, "ROLLBACK").catch(() => undefined);
    throw error;
  }
}

async function merge(
  db: sqlite3.Database,
  hasBase: boolean,
  options: MergeOptions
): Promise<MergeResult> {
  const { both } = options;
  const columns = await checkSame(db, hasBase);
  const counter = await get<{ int_1: number }>(
    db,
    "SELECT int_1 FROM main.agentRegistry WHERE registry_id = 'localUpdateCount'"
  );
  if (typeof counter?.int_1 !== "number")
    throw new Error("Not a rekordbox library (no localUpdateCount)");
  let usn = counter.int_1;
  let changed = 0;
  const at = now();
  const count = async (sql: string) => (await get<{ n: number }>(db, sql))!.n;
  const ids = async (sql: string) => new Set((await all<{ ID: string }>(db, sql)).map((r) => r.ID));
  const compared = (table: string, ignored: string[] = []) =>
    columns[table].filter((c) => !BOOKKEEPING.test(c) && !ignored.includes(c));

  /** The `id`s of rows `schema` has other than the last common version (or not at all, or anew). */
  const edited = async (schema: string, table: string, ignored: string[] = [], id = "ID") => {
    const rows = (from: string) =>
      `SELECT ${quoted(compared(table, ignored))} FROM ${from}.${table} WHERE rb_local_deleted = 0`;
    return ids(
      `SELECT ${id} AS ID FROM (${rows(schema)} EXCEPT ${rows("base")})
       UNION SELECT ${id} FROM (${rows("base")} EXCEPT ${rows(schema)})`
    );
  };
  /** Both ways: the rows of a table this library's version counts for. */
  const keep = async (table: string) => {
    await run(db, "DELETE FROM sync_keep");
    if (!both || (!hasBase && !both.wins)) return;
    const mine = await (hasBase ? edited("main", table) : ids(`SELECT ID FROM main.${table}`));
    if (hasBase && !both.wins) for (const id of await edited("lead", table)) mine.delete(id);
    for (const id of mine) await run(db, "INSERT INTO sync_keep (id) VALUES (?)", [id]);
  };

  /** Copies the rows picked into sync_ids, each with the next change number, as rekordbox does. */
  const copy = async (table: string, own: Record<string, string> = {}) => {
    const n = await count("SELECT COUNT(*) AS n FROM sync_ids");
    if (!n) return;
    const values = columns[table].map(
      (c) =>
        own[c] ??
        (c === "rb_local_usn" ? `${usn} + i.n` : c === "updated_at" ? `'${at}'` : `l."${c}"`)
    );
    await run(
      db,
      `INSERT OR REPLACE INTO main.${table} (${quoted(columns[table])})
       SELECT ${values.join(", ")} FROM sync_ids i JOIN lead.${table} l ON l.ID = i.id
       LEFT JOIN main.${table} m ON m.ID = l.ID LEFT JOIN sync_songs s ON s.id = l.ID`
    );
    usn += n;
    changed += n;
  };
  /** Picks the leader's rows that are missing or different here. */
  const pick = async (table: string, where = "1", differs = "0", ignored: string[] = []) => {
    const cols = compared(table, ignored);
    await run(db, "DELETE FROM sync_ids");
    await run(
      db,
      `INSERT INTO sync_ids (id)
       SELECT l.ID FROM lead.${table} l LEFT JOIN main.${table} m ON m.ID = l.ID
       LEFT JOIN sync_songs s ON s.id = l.ID
       WHERE l.rb_local_deleted = 0 AND (${where}) AND (m.ID IS NULL OR m.rb_local_deleted <> 0
         OR (${of("l", cols)}) IS NOT (${of("m", cols)}) OR ${differs})`
    );
  };
  const remove = async (table: string, where: string) => {
    const n = await count(`SELECT COUNT(*) AS n FROM main.${table} WHERE ${where}`);
    if (!n) return;
    await run(db, `DELETE FROM main.${table} WHERE ${where}`);
    usn++;
    changed += n;
  };

  const partySongs = await leaveOutParty(db, hasBase);

  // --- songs
  const fileColumns = FILE_COLUMNS.filter((c) => columns.djmdContent.includes(c));
  /** Songs `schema` changed since the last common version, with all that belongs to them. */
  const editedSongs = async (schema: string, folders: Set<string>) => {
    const songs = await edited(schema, "djmdContent", [...OWN_SONG_COLUMNS, ...fileColumns]);
    // another file is no edit, the same one written to is
    const written = await ids(
      `SELECT s.ID FROM ${schema}.djmdContent s JOIN base.djmdContent b ON b.ID = s.ID
       WHERE s.rb_local_deleted = 0 AND b.rb_local_deleted = 0 AND s.FileNameL IS b.FileNameL
         AND (${of("s", fileColumns)}) IS NOT (${of("b", fileColumns)})`
    );
    for (const id of written) songs.add(id);
    for (const table of PER_SONG)
      for (const id of await edited(schema, table, [], "ContentID")) songs.add(id);
    const paths = await all<Song>(
      db,
      `SELECT ID, AnalysisDataPath, ImagePath FROM ${schema}.djmdContent`
    );
    for (const song of paths) if (songFolders(song).some((f) => folders.has(f))) songs.add(song.ID);
    return songs;
  };
  const edits =
    both && hasBase
      ? {
          mine: await editedSongs("main", both.mineFiles),
          theirs: await editedSongs("lead", both.theirFiles),
          had: await ids("SELECT ID FROM base.djmdContent WHERE rb_local_deleted = 0")
        }
      : null;
  const { missing, held, doubles, skipped, apart } = await planSongs(db, options, edits);
  for (const song of partySongs) for (const folder of songFolders(song)) skipped.add(folder);
  for (const table of SHARED) {
    await keep(table);
    await pick(table, "l.ID NOT IN (SELECT id FROM sync_keep)");
    await copy(table);
  }
  const otherFile = `(${of("l", fileColumns)}) IS NOT (${of("m", fileColumns)})`;
  await pick("djmdContent", "s.take", `s.moved OR (NOT s.other AND ${otherFile})`, [
    ...OWN_SONG_COLUMNS,
    ...fileColumns
  ]);
  await copy("djmdContent", {
    ...Object.fromEntries(
      fileColumns.map((c) => [c, `CASE WHEN s.other THEN m."${c}" ELSE l."${c}" END`])
    ),
    FolderPath: "s.path",
    rb_file_id: "s.file",
    DJPlayCount: "MAX(COALESCE(l.DJPlayCount, 0), COALESCE(m.DJPlayCount, 0))",
    TrackInfoUpdated: "COALESCE(m.TrackInfoUpdated, l.TrackInfoUpdated)",
    DeviceID: "(SELECT DeviceID FROM main.djmdProperty LIMIT 1)"
  });
  // a song that stays as it is here still goes where its file went
  const moved = "(SELECT id FROM sync_songs WHERE moved AND NOT take)";
  const follows = await count(`SELECT COUNT(*) AS n FROM main.djmdContent WHERE ID IN ${moved}`);
  if (follows) {
    await run(
      db,
      `UPDATE main.djmdContent SET rb_local_usn = ?, updated_at = ?,
         (FolderPath, rb_file_id, ${quoted(fileColumns)}) =
           (SELECT s.path, s.file, ${of("l", fileColumns)} FROM sync_songs s
            JOIN lead.djmdContent l ON l.ID = s.id WHERE s.id = djmdContent.ID)
       WHERE ID IN ${moved}`,
      [++usn, at]
    );
    changed += follows;
  }
  for (const table of PER_SONG) {
    // first: a cue set here may hold the place of one of the leader's
    await remove(
      table,
      `ContentID IN (SELECT id FROM sync_songs WHERE take)
       AND ID NOT IN (SELECT ID FROM lead.${table} WHERE rb_local_deleted = 0)`
    );
    await pick(table, "l.ContentID IN (SELECT id FROM sync_songs WHERE take)");
    await copy(table);
  }
  // where the analysis files are is each computer's own; not counted, it goes with the next change
  if (options.files !== false)
    await run(
      db,
      `UPDATE main.contentFile SET rb_local_path = ?1 || REPLACE(Path, '/', ?2)
       WHERE rb_local_path <> ?1 || REPLACE(Path, '/', ?2)`,
      [shareDir(), path.sep]
    );
  if (hasBase) {
    const [had, gone] = [
      await count("SELECT COUNT(*) AS n FROM base.djmdContent WHERE rb_local_deleted = 0"),
      await ids(`SELECT ID FROM base.djmdContent WHERE rb_local_deleted = 0
                 AND ID NOT IN (SELECT id FROM sync_songs)`)
    ];
    if (gone.size > FEW_SONGS && gone.size > had / 5)
      throw new Error(
        `${gone.size} of ${had} songs were deleted from the rekordbox library since the last sync: nothing is synced. To go on without deleting them, switch the rekordbox library off and on again on every computer`
      );
    await run(db, "DELETE FROM sync_ids");
    for (const id of gone)
      if (!edits?.mine.has(id)) await run(db, "INSERT INTO sync_ids (id) VALUES (?)", [id]);
    const shorter = await ids(`SELECT DISTINCT PlaylistID AS ID FROM main.djmdSongPlaylist
      WHERE ContentID IN (SELECT id FROM sync_ids)`);
    for (const table of [...PER_SONG, "djmdSongPlaylist"])
      await remove(table, "ContentID IN (SELECT id FROM sync_ids)");
    await remove("djmdContent", "ID IN (SELECT id FROM sync_ids)");
    for (const id of shorter)
      await run(
        db,
        `UPDATE main.djmdSongPlaylist SET TrackNo = r.n FROM
           (SELECT ID AS row, ROW_NUMBER() OVER (ORDER BY TrackNo) AS n
            FROM main.djmdSongPlaylist WHERE PlaylistID = ? AND rb_local_deleted = 0) r
         WHERE djmdSongPlaylist.ID = r.row`,
        [id]
      );
  }

  // --- playlists, but for the LedRoom Sets
  const theirs = await playlistIds(db, "lead");
  const ours = new Set(await playlistIds(db, "main"));
  const had = new Set(hasBase ? await playlistIds(db, "base") : []);
  const present = await ids("SELECT ID FROM main.djmdContent WHERE rb_local_deleted = 0");
  const leads = await ids("SELECT id AS ID FROM sync_songs");
  const heldBefore = new Set(both?.held);
  const tracks = async (schema: string, playlist: string) =>
    (
      await all<Track>(
        db,
        `SELECT ID, ContentID, UUID FROM ${schema}.djmdSongPlaylist
         WHERE PlaylistID = ? AND rb_local_deleted = 0 ORDER BY TrackNo`,
        [playlist]
      )
    ).filter((t) => present.has(t.ContentID));
  /** The playlist as both had it last, without the songs that were left out here. */
  const before = async (playlist: string) =>
    had.has(playlist)
      ? (await tracks("base", playlist)).filter((t) => !heldBefore.has(t.ContentID))
      : [];
  /** Whether a playlist changed in more than its place since the last common version. */
  const renamed = async (schema: string) =>
    both && hasBase ? edited(schema, "djmdPlaylist", ["Seq"]) : new Set<string>();
  const [renamedHere, renamedThere] = [await renamed("main"), await renamed("lead")];

  const lists: string[] = [];
  for (const id of theirs) {
    const deletedHere = both && had.has(id) && !ours.has(id);
    if (deletedHere && !renamedThere.has(id)) {
      if (sameSongs(await tracks("lead", id), await tracks("base", id))) continue;
    }
    lists.push(id);
    await run(db, "INSERT INTO sync_playlists (id) VALUES (?)", [id]);
  }
  await keep("djmdPlaylist");
  await pick(
    "djmdPlaylist",
    `l.ID IN (SELECT id FROM sync_playlists)
     AND (m.ID IS NULL OR l.ID NOT IN (SELECT id FROM sync_keep))`
  );
  await copy("djmdPlaylist");
  // rekordbox adds one of these with every new playlist
  await keep("djmdCloudFilterPlaylist");
  await pick(
    "djmdCloudFilterPlaylist",
    `l.PlaylistUUID IN (SELECT UUID FROM lead.djmdPlaylist WHERE ID IN (SELECT id FROM sync_playlists))
     AND (m.ID IS NULL OR l.ID NOT IN (SELECT id FROM sync_keep))`
  );
  await copy("djmdCloudFilterPlaylist");
  for (const playlist of lists) {
    const [lead, here] = [await tracks("lead", playlist), await tracks("main", playlist)];
    const wanted = both
      ? mergeTracks(ours.has(playlist) ? await before(playlist) : [], here, lead, both.wins)
      : // songs only this computer has stay in the playlist, behind the leader's
        [...lead, ...here.filter((t) => !leads.has(t.ContentID))];
    if (sameSongs(here, wanted)) continue;
    await run(db, "DELETE FROM main.djmdSongPlaylist WHERE PlaylistID = ?", [playlist]);
    for (const [i, { ID, ContentID, UUID }] of wanted.entries())
      await run(
        db,
        `INSERT OR REPLACE INTO main.djmdSongPlaylist
           (ID, PlaylistID, ContentID, TrackNo, UUID, rb_local_usn, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [ID, playlist, ContentID, i + 1, UUID, ++usn, at, at]
      );
    changed += wanted.length || 1;
  }
  const still = new Set(theirs);
  for (const id of had) {
    if (still.has(id) || !ours.has(id)) continue;
    if (both) {
      const same = sameSongs(await tracks("main", id), await before(id));
      if (renamedHere.has(id) || !same) continue;
    }
    await run(db, "DELETE FROM main.djmdSongPlaylist WHERE PlaylistID = ?", [id]);
    await run(db, "DELETE FROM main.djmdPlaylist WHERE ID = ?", [id]);
    usn++;
    changed++;
  }
  // what is left of a deleted folder comes out of it
  await run(
    db,
    `UPDATE main.djmdPlaylist SET ParentID = 'root', rb_local_usn = ?
     WHERE ParentID <> 'root' AND ParentID NOT IN (SELECT ID FROM main.djmdPlaylist)`,
    [++usn]
  );
  // two new ones in the same place: the one only this computer has goes to the end
  const clashing = await ids(
    `SELECT m.ID FROM main.djmdPlaylist m WHERE m.ID NOT IN (SELECT id FROM sync_playlists)
     AND EXISTS (SELECT 1 FROM main.djmdPlaylist o WHERE o.ParentID = m.ParentID AND o.Seq = m.Seq
                 AND o.ID IN (SELECT id FROM sync_playlists)) ORDER BY m.Seq`
  );
  for (const id of clashing)
    await run(
      db,
      `UPDATE main.djmdPlaylist SET rb_local_usn = ?1, Seq = (SELECT MAX(o.Seq) + 1
         FROM main.djmdPlaylist o WHERE o.ParentID = djmdPlaylist.ParentID) WHERE ID = ?2`,
      [++usn, id]
    );
  await run(db, "UPDATE main.agentRegistry SET int_1 = ? WHERE registry_id = 'localUpdateCount'", [
    usn
  ]);
  return { changed, missing, held, doubles, skipped, apart };
}

/**
 * Takes the party requests out of the other library and the last common version: those here count as
 * only here, so they stay, and the other's are not seen. A song that was moved out of the folder is
 * a new one for the others. Returns the songs.
 */
async function leaveOutParty(
  db: sqlite3.Database,
  hasBase: boolean
): Promise<Pick<Song, "AnalysisDataPath" | "ImagePath">[]> {
  const schemas = hasBase ? ["main", "lead", "base"] : ["main", "lead"];
  const from = (table: string, columns: string, where: string) =>
    schemas.map((s) => `SELECT ${columns} FROM ${s}.${table} WHERE ${where}`).join(" UNION ");
  const songs = await all<Pick<Song, "AnalysisDataPath" | "ImagePath">>(
    db,
    from("djmdContent", "ID, AnalysisDataPath, ImagePath", PARTY_SONG)
  );
  // base first: it goes by what the leader's still says
  for (const schema of hasBase ? ["base", "lead"] : ["lead"]) {
    const ids = (table: string, where: string) =>
      schema === "base" ? from(table, "ID", where) : `SELECT ID FROM lead.${table} WHERE ${where}`;
    const [party, lists] = [ids("djmdContent", PARTY_SONG), ids("djmdPlaylist", PARTY_PLAYLIST)];
    await run(
      db,
      `DELETE FROM ${schema}.djmdSongPlaylist WHERE ContentID IN (${party}) OR PlaylistID IN (${lists})`
    );
    await run(db, `DELETE FROM ${schema}.djmdContent WHERE ID IN (${party})`);
    await run(db, `DELETE FROM ${schema}.djmdPlaylist WHERE ID IN (${lists})`);
  }
  return songs;
}

/**
 * A playlist changed on one side or both since `base`: songs added on either side are in, songs
 * removed on either side are out; the order is that of the side that changed it, or that wins.
 */
export function mergeTracks<T extends { ContentID: string }>(
  base: T[],
  mine: T[],
  theirs: T[],
  wins: boolean
): T[] {
  if (sameSongs(mine, base)) return theirs;
  if (sameSongs(theirs, base)) return mine;
  const [first, second] = wins ? [mine, theirs] : [theirs, mine];
  const [had, inFirst, inSecond] = [base, first, second].map(
    (list) => new Set(list.map((t) => t.ContentID))
  );
  return [
    ...first.filter((t) => inSecond.has(t.ContentID) || !had.has(t.ContentID)),
    ...second.filter((t) => !inFirst.has(t.ContentID) && !had.has(t.ContentID))
  ];
}

/** Each table's columns. Throws when the libraries are not two copies of one, or of two versions. */
async function checkSame(
  db: sqlite3.Database,
  hasBase: boolean
): Promise<Record<string, string[]>> {
  const id = (schema: string) =>
    get<{ DBID: string }>(db, `SELECT DBID FROM ${schema}.djmdProperty LIMIT 1`);
  const [here, lead] = [await id("main"), await id("lead")];
  if (!here?.DBID || here.DBID !== lead?.DBID)
    throw new Error(
      "This rekordbox library is not a copy of the other one: restore its rekordbox backup here once"
    );
  const columns: Record<string, string[]> = {};
  for (const table of TABLES) {
    const names = async (schema: string) =>
      (await all<{ name: string }>(db, `PRAGMA ${schema}.table_info(${table})`)).map((c) => c.name);
    columns[table] = await names("main");
    for (const other of hasBase ? ["lead", "base"] : ["lead"])
      if ([...columns[table]].sort().join() !== (await names(other)).sort().join())
        throw new Error(
          "The computers have different rekordbox versions: update rekordbox on both, then switch the rekordbox library off and on again here"
        );
  }
  return columns;
}

/** The folders in rekordbox's share folder with a song's analysis and artwork. */
export const songFolders = (song: {
  AnalysisDataPath: string | null;
  ImagePath: string | null;
}): string[] =>
  [song.AnalysisDataPath, song.ImagePath]
    .filter((p): p is string => !!p)
    .map((p) => path.posix.dirname(p));

/**
 * Fills sync_songs: the leader's songs with the path and file number each has here, whether that is
 * a new one, whether the song is taken, and whether its file here is another one than the leader's
 * (converted on one side only). `edits`: the songs changed since the last common
 * version, here and by the other, and those it had.
 */
async function planSongs(
  db: sqlite3.Database,
  { files = true, both, settled, samePaths }: MergeOptions,
  edits: { mine: Set<string>; theirs: Set<string>; had: Set<string> } | null
): Promise<Omit<MergeResult, "changed">> {
  const songs = (schema: string) =>
    all<Song>(
      db,
      `SELECT ID, FolderPath, AnalysisDataPath, ImagePath, FileSize FROM ${schema}.djmdContent WHERE rb_local_deleted = 0`
    );
  const lead = await songs("lead");
  if (!lead.length) throw new Error("The other computer's rekordbox library is empty: not taken");
  const here = new Map((await songs("main")).map((s) => [s.ID, s.FolderPath]));
  const folders = folderMap(
    lead.flatMap(({ ID, FolderPath }) => {
      const own = here.get(ID);
      return FolderPath && own ? [[FolderPath, own] as [string, string]] : [];
    })
  );
  /**
   * The file and the path it is found at: an accent may be written in two ways (NFC, NFD). With a
   * size, one of another size is another recording that only has the same name.
   */
  const fileOf = async (file: string | null | undefined, size?: number | null) => {
    if (!files || !file || !path.isAbsolute(file)) return null;
    for (const at of new Set([file, file.normalize("NFC"), file.normalize("NFD")])) {
      const stat = await fs.promises.stat(at, { bigint: true }).catch(() => null);
      if (stat && (!size || Number(stat.size) === size)) return { at, ino: stat.ino };
    }
    return null;
  };
  const plain = (file: string) => file.normalize().toLowerCase();
  const taken = new Set([...here.values()].filter((f) => f !== null).map(plain));
  const heldBefore = new Set(both?.held);
  const result = {
    ...{ missing: 0, doubles: 0, held: [] as string[], apart: [] as string[] },
    skipped: new Set<string>()
  };
  const settledPlaces = new Set(settled);
  for (const song of lead) {
    const { ID, FolderPath } = song;
    const own = here.get(ID);
    const known = here.has(ID);
    let mapped = samePaths ? FolderPath : FolderPath && mapPath(FolderPath, folders);
    if (own && mapped?.normalize() === own.normalize()) mapped = own;
    let take = true;
    if (both && known)
      take = edits ? !edits.mine.has(ID) || (edits.theirs.has(ID) && !both.wins) : !both.wins;
    // deleted here, and not changed by the other since
    const deleted = !known && !!edits?.had.has(ID) && !heldBefore.has(ID) && !edits.theirs.has(ID);
    if (deleted) take = false;
    if (!take) for (const folder of songFolders(song)) result.skipped.add(folder);

    // a song whose file is where it was stays there
    let target = own ?? mapped ?? FolderPath;
    let file = await fileOf(target, known ? null : song.FileSize);
    if (file && !known) target = file.at;
    if (files ? !file && mapped && mapped !== target : !both && mapped) {
      const there = await fileOf(mapped, song.FileSize);
      if (there) mapped = there.at;
      if (there || !files) [target, file] = [mapped, there];
    }
    if (!files && known && own !== target) {
      const place = `${ID} ${FolderPath}`;
      result.apart.push(place);
      if (!samePaths && settledPlaces.has(place)) target = own ?? null;
    }
    // streamed songs have no file
    const local = !!FolderPath && /^(\/|[a-z]:\/)/i.test(FolderPath);
    if (files && !deleted) {
      const double = !known && !!target && local && taken.has(plain(target));
      // shortcut: a file both computers imported on their own stays two entries, each on its
      // computer; join them (cues, playlists) when that happens a lot
      if (both?.hold && double) result.doubles++;
      else if (local && (known ? mapped && (!file || target !== mapped) : !file)) result.missing++;
      if (both?.hold && !known && local && (double || !file)) {
        result.held.push(ID);
        take = false;
      }
    }
    const name = (place: string | null) => place?.normalize().split("/").at(-1);
    const other = !!own && own === target && name(own) !== name(FolderPath);
    await run(
      db,
      `INSERT INTO sync_songs (id, path, file, moved, take, other) VALUES (?1, ?2,
         COALESCE(?3, (SELECT rb_file_id FROM main.djmdContent WHERE ID = ?1)), ?4, ?5, ?6)`,
      [
        ID,
        target,
        file ? String(file.ino) : null,
        known && own !== target ? 1 : 0,
        take ? 1 : 0,
        other ? 1 : 0
      ]
    );
  }
  return result;
}

/** A library's playlists and folders, but for the LedRoom Sets folder and what is in it. */
async function playlistIds(db: sqlite3.Database, schema: string): Promise<string[]> {
  const rows = await all<{ ID: string }>(
    db,
    `WITH RECURSIVE sets(id) AS (
       SELECT ID FROM ${schema}.djmdPlaylist WHERE ParentID = 'root' AND Attribute = 1 AND Name = ?
       UNION SELECT p.ID FROM ${schema}.djmdPlaylist p JOIN sets ON p.ParentID = sets.id)
     SELECT ID FROM ${schema}.djmdPlaylist
     WHERE rb_local_deleted = 0 AND ID NOT IN (SELECT id FROM sets)`,
    [SYNC_FOLDER]
  );
  return rows.map((r) => r.ID);
}
