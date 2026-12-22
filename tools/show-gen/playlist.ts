/**
 * The song IDs of a rekordbox playlist in its order, one per line, for generating a
 * playlist's shows in a batch (run under Electron as Node, like analyse.ts).
 * Usage: playlist.cjs "<playlist name>" [count]
 */
import { RekordboxRepository } from "../../src/backend/nest/features/rekordbox-db/rekordbox-db.repository";

async function main() {
  const [name, count] = process.argv.slice(2);
  const rows = await new RekordboxRepository().withOwnConnection(
    (db) =>
      new Promise<{ ID: string; Title: string; Playlist: string; Name: string }[]>((res, rej) =>
        db.all(
          // part of the name, any case: rekordbox names carry emoji and odd spacing
          `SELECT c.ID, c.Title, p.ID AS Playlist, p.Name FROM djmdPlaylist p
           JOIN djmdSongPlaylist sp ON sp.PlaylistID = p.ID AND sp.rb_local_deleted = 0
           JOIN djmdContent c ON c.ID = sp.ContentID
           WHERE p.rb_local_deleted = 0 AND p.Name LIKE ? ORDER BY sp.TrackNo`,
          [`%${name}%`],
          (err, r) => (err ? rej(err) : res(r as never))
        )
      )
  );
  const names = [...new Set(rows.map((r) => `${r.Name} (${r.Playlist})`))];
  if (names.length > 1) throw new Error(`Several playlists match ${name}: ${names.join(", ")}`);
  if (!rows.length) throw new Error(`No playlist matching ${name} (or it is empty)`);
  for (const r of rows.slice(0, count ? Number(count) : undefined)) console.log(`${r.ID}\t${r.Title}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
