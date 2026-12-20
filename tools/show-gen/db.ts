/**
 * The show generator's access to LEDroom's show database (run under Electron as
 * Node for better-sqlite3). Safe while the app runs: it rereads a song's regions
 * when the song is opened.
 *   db.cjs <timeline.db> devices          prints the strips as JSON
 *   db.cjs <timeline.db> write <show.json> replaces the song's regions, sets its colors
 */
import { SqliteTimelineRepository } from "../../src/backend/nest/features/led/timeline.sqlite";
import fs from "fs";

const [dbPath, command, file] = process.argv.slice(2);
const repo = SqliteTimelineRepository.tryOpen(dbPath);
if (!repo) throw new Error(`Cannot open ${dbPath}`);

if (command === "devices") {
  console.log(JSON.stringify(repo.listDevices()));
} else if (command === "write") {
  const show = JSON.parse(fs.readFileSync(file, "utf8"));
  const before = repo.listRegions(show.songId).length;
  const saved = repo.replaceRegions(show.songId, show.regions);
  const settings = repo.getSongSettings(show.songId);
  repo.saveSongSettings({ ...settings, songId: show.songId, palette: show.palette });
  console.log(`${show.songId}: ${before} regions replaced by ${saved.length}`);
} else {
  throw new Error(`Unknown command ${command}`);
}
