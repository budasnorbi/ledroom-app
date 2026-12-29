/**
 * A copy of this machine's rekordbox library for a test: LEDroom opens master.db to
 * write its sets into it, and a test must never write into the real one.
 */
import fs from "fs";
import path from "path";
import sqlite3 from "@journeyapps/sqlcipher";
import { rekordboxDbKey } from "../../src/backend/nest/features/rekordbox-db/rekordbox-db.repository";
import { rekordboxDir } from "../../src/backend/nest/features/rekordbox-db/rekordbox-paths";
import {
  readSyncFolder,
  writeSyncFolder
} from "../../src/backend/nest/features/set-builder/rekordbox-playlists";

/** Copies master.db into `dir`; the env entry that points LEDroom at the copy. */
export async function copyLibrary(dir: string): Promise<{ LEDROOM_REKORDBOX_DB: string }> {
  const copy = path.join(dir, "master.db");
  for (const suffix of ["", "-wal", "-shm"]) {
    const from = path.join(rekordboxDir(), "master.db" + suffix);
    if (fs.existsSync(from)) fs.copyFileSync(from, copy + suffix);
  }
  // empty the copy's LedRoom Sets folder, or the app imports the real sets as its own
  const db = new sqlite3.Database(copy);
  try {
    await new Promise<void>((res, rej) =>
      db.exec(`PRAGMA cipher_compatibility = 4; PRAGMA key = '${rekordboxDbKey()}';`, (e) =>
        e ? rej(e) : res()
      )
    );
    const real = await readSyncFolder(db);
    await writeSyncFolder(
      db,
      [],
      real.map((p) => p.id)
    );
  } finally {
    await new Promise((res) => db.close(res));
  }
  return { LEDROOM_REKORDBOX_DB: copy };
}
