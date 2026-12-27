import fs from "fs";
import path from "path";

/** Files that show a folder holds the app's data (not just what Electron creates at start). */
const DATA_MARKERS = ["ledroom-sets.db", "ledroom-timeline.db", "Local Storage"];
/** In the old folder while its files are on the way: a move cut off is finished at the next start. */
const MOVING = ".moving-to-ledroom";

/**
 * Moves the app's data from the folder of its old name to the current one, once:
 * only when the old folder has data and the new one has none yet, and only
 * between sibling folders (the default app data place). Entries are
 * moved one by one, so what Electron already created in the new folder (it may
 * do so before the app's code runs) stays and is not overwritten. Throws when the
 * data is in use: started without it, the app would make new data and never look again.
 */
export function moveLegacyUserData(legacyDir: string, currentDir: string): string[] {
  let locked: unknown;
  try {
    if (path.resolve(legacyDir) === path.resolve(currentDir)) return [];
    // Only between the default folders (both in %APPDATA%): a run with its own
    // --user-data-dir (the e2e tests' temp folders) must never take the real data.
    if (path.dirname(path.resolve(legacyDir)) !== path.dirname(path.resolve(currentDir))) return [];
    const has = (dir: string) => DATA_MARKERS.some((m) => fs.existsSync(path.join(dir, m)));
    const moving = path.join(legacyDir, MOVING);
    if (!fs.existsSync(moving) && (!has(legacyDir) || has(currentDir))) return [];
    fs.mkdirSync(currentDir, { recursive: true });
    const moved: string[] = [];
    const names = fs.readdirSync(legacyDir).filter((n) => n !== MOVING);
    fs.writeFileSync(moving, "");
    for (const name of names) {
      const to = path.join(currentDir, name);
      if (fs.existsSync(to)) continue;
      try {
        fs.renameSync(path.join(legacyDir, name), to);
        moved.push(name);
      } catch (error) {
        // locked (an old copy still running): a cache can stay, the data goes as a whole
        if (!/^ledroom-|^Local Storage$/.test(name)) continue;
        locked = error;
        break;
      }
    }
    if (!locked) {
      fs.rmSync(moving, { force: true });
      return moved;
    }
    for (const name of moved)
      fs.renameSync(path.join(currentDir, name), path.join(legacyDir, name));
  } catch {
    if (!locked) return [];
  }
  throw new Error(
    `Your shows and sets are still in use by an older LEDroom. Close it (or restart the computer), then open LEDroom again.\n\n${(locked as Error).message}`
  );
}
