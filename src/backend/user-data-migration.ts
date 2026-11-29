import fs from "fs";
import path from "path";

/** Files that show a folder holds the app's data (not just what Electron creates at start). */
const DATA_MARKERS = ["ledroom-sets.db", "ledroom-timeline.db", "Local Storage"];

/**
 * Moves the app's data from the folder of its old name to the current one, once:
 * only when the old folder has data and the new one has none yet, and only
 * between sibling folders (the default app data place). Entries are
 * moved one by one, so what Electron already created in the new folder (it may
 * do so before the app's code runs) stays and is not overwritten. Never throws:
 * at worst the app starts with empty data, the old folder untouched.
 */
export function moveLegacyUserData(legacyDir: string, currentDir: string): string[] {
  try {
    if (path.resolve(legacyDir) === path.resolve(currentDir)) return [];
    // Only between the default folders (both in %APPDATA%): a run with its own
    // --user-data-dir (the e2e tests' temp folders) must never take the real data.
    if (path.dirname(path.resolve(legacyDir)) !== path.dirname(path.resolve(currentDir))) return [];
    const has = (dir: string) => DATA_MARKERS.some((m) => fs.existsSync(path.join(dir, m)));
    if (!has(legacyDir) || has(currentDir)) return [];
    fs.mkdirSync(currentDir, { recursive: true });
    const moved: string[] = [];
    for (const name of fs.readdirSync(legacyDir)) {
      const to = path.join(currentDir, name);
      if (fs.existsSync(to)) continue;
      try {
        fs.renameSync(path.join(legacyDir, name), to);
        moved.push(name);
      } catch {
        // locked (an old copy still running) or on another drive: leave it
      }
    }
    return moved;
  } catch {
    return [];
  }
}
