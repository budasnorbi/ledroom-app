import os from "os";
import path from "path";

/**
 * rekordbox's own data folder (master.db, share/ with the analysis files and artwork):
 *  - Windows: %APPDATA%\Pioneer\rekordbox
 *  - macOS:   ~/Library/Pioneer/rekordbox (not under Application Support, where
 *    appdata-path points)
 * Same rule as rekordbox/node/index.js.
 */
export function rekordboxDir(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return path.join(os.homedir(), "Library", "Pioneer", "rekordbox");
  const appData = process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "Pioneer", "rekordbox");
}

/** The encrypted collection database (tests point LEDROOM_REKORDBOX_DB at a copy: the app writes playlists). */
export const masterDbPath = () =>
  process.env.LEDROOM_REKORDBOX_DB || path.join(rekordboxDir(), "master.db");

/** Root that djmdContent.AnalysisDataPath and ImagePath ("/PIONEER/...") are relative to. */
export const shareDir = () => path.join(rekordboxDir(), "share");
