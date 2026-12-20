import fs from "fs";
import os from "os";
import path from "path";

/** Electron's `app`, or undefined outside the app (tests, tools run with node). */
function electronApp(): import("electron").App | undefined {
  try {
    return (require("electron") as Partial<typeof import("electron")>).app;
  } catch {
    return undefined;
  }
}

/** A `bin` folder in the user's app data that LEDroom always searches: downloaded tools can go here. */
export function toolBinDir(): string {
  const app = electronApp();
  return path.join(app?.getPath ? app.getPath("userData") : os.tmpdir(), "bin");
}

/**
 * Folders a command is looked for in: LEDroom's own bin folder first, then PATH,
 * a user Python's Scripts folders (`pip install --user`) on Windows, the
 * Homebrew folders on macOS (apps started from Finder get no Homebrew PATH) and
 * Tailscale's install folder.
 */
export function searchDirs(): string[] {
  const dirs = [toolBinDir(), ...(process.env.PATH ?? "").split(path.delimiter)];
  if (process.platform === "win32" && process.env.APPDATA) {
    const py = path.join(process.env.APPDATA, "Python");
    try {
      for (const v of fs.readdirSync(py)) dirs.push(path.join(py, v, "Scripts"));
    } catch {
      // no user Python packages
    }
  }
  if (process.platform === "win32" && process.env.ProgramFiles)
    dirs.push(path.join(process.env.ProgramFiles, "Tailscale"));
  if (process.platform === "darwin")
    dirs.push("/opt/homebrew/bin", "/usr/local/bin", "/Applications/Tailscale.app/Contents/MacOS");
  return dirs.filter(Boolean);
}

/** The full path of a command (`ffmpeg`, `deno`) in searchDirs(), else null. */
export function findTool(cmd: string): string | null {
  const exe = process.platform === "win32" ? `${cmd}.exe` : cmd;
  for (const d of searchDirs()) {
    const p = path.join(d, exe);
    if (fs.existsSync(p)) return p;
  }
  return null;
}
