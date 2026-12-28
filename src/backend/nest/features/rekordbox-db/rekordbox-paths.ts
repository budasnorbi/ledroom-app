import os from "os";
import path from "path";
import { savedFolders } from "../app-config/folders";

/**
 * rekordbox's own data folder (master.db, share/ with the analysis files and artwork):
 *  - Windows: %APPDATA%\Pioneer\rekordbox
 *  - macOS:   ~/Library/Pioneer/rekordbox (not under Application Support, where
 *    appdata-path points)
 * Same rule as rekordbox/node/index.js.
 */
export function defaultRekordboxDir(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return path.join(os.homedir(), "Library", "Pioneer", "rekordbox");
  const appData = process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "Pioneer", "rekordbox");
}

/** The folder the user picked (setup card, Settings), else rekordbox's default one. */
export const rekordboxDir = (platform: NodeJS.Platform = process.platform): string =>
  savedFolders().rekordboxDir || defaultRekordboxDir(platform);

/**
 * The encrypted collection database. A picked folder wins; else tests point
 * LEDROOM_REKORDBOX_DB at a copy (the app writes playlists).
 */
export const masterDbPath = () => {
  const picked = savedFolders().rekordboxDir;
  if (picked) return path.join(picked, "master.db");
  return process.env.LEDROOM_REKORDBOX_DB || path.join(defaultRekordboxDir(), "master.db");
};

/** Root that djmdContent.AnalysisDataPath and ImagePath ("/PIONEER/...") are relative to. */
export const shareDir = () => path.join(rekordboxDir(), "share");

/** Whether two paths are one library: Windows does not tell letter case apart, nor "/" and "\\". */
export function sameLibrary(a: string, b: string): boolean {
  const [x, y] = [path.resolve(a), path.resolve(b)];
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
}
