import { app } from "electron";

/**
 * Started with a data folder of its own (tests, a copy of the DJ's data): the servers and
 * the rekordbox library saved in it are the DJ's real ones, so nothing syncs by itself.
 */
export function isTestCopy(): boolean {
  try {
    return app.commandLine.hasSwitch("user-data-dir");
  } catch {
    return false; // not running under Electron
  }
}
