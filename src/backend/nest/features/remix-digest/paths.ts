import fs from "fs";
import path from "path";

/** LEDroom's app data folder; the working directory outside Electron (tests, tools). */
export function userDataDir(): string {
  try {
    return (require("electron") as typeof import("electron")).app.getPath("userData");
  } catch {
    return process.cwd(); // not running under Electron
  }
}

/** Remix Digest's cache folder (Billboard dataset): `remix-digest` in the app data folder. */
export function digestDir(): string {
  const dir = path.join(userDataDir(), "remix-digest");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
