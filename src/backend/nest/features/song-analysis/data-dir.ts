import fs from "fs";
import path from "path";
import { savedFolders } from "../app-config/folders";

/** Electron's `app`, or undefined outside the app (tests, tools run with node). */
function electronApp(): import("electron").App | undefined {
  try {
    return (require("electron") as Partial<typeof import("electron")>).app;
  } catch {
    return undefined;
  }
}

/**
 * Folders the app's own files (.env, analysis-import) are looked for in, first
 * match wins: the working directory while developing (the repo), and the user's
 * app data folder. An installed app starts with whatever working directory its
 * shortcut has (often the install folder, or system32), so there only the app
 * data folder counts.
 */
export function appFileRoots(): string[] {
  const app = electronApp();
  if (!app?.getPath) return [process.cwd()];
  const userData = app.getPath("userData");
  return app.isPackaged ? [userData] : [process.cwd(), userData];
}

/**
 * The folder for the songs' analysis files (mix bands,
 * section marks, AI history): the one the user picked, else LEDROOM_DATA_DIR, else
 * `analysis-import` in the repo while developing, in the user's app data folder once installed.
 */
export function analysisDir(): string {
  return (
    savedFolders().analysisDir ||
    process.env.LEDROOM_DATA_DIR ||
    path.join(appFileRoots()[0], "analysis-import")
  );
}

/**
 * A setting from the environment or the app's .env file (the main process gets
 * no .env values of its own in this build setup).
 */
export function setting(name: string): string | undefined {
  if (process.env[name]) return process.env[name];
  // the repo's .env while developing; an installed app reads the one in its app data folder
  for (const root of appFileRoots()) {
    try {
      const line = fs
        .readFileSync(path.join(root, ".env"), "utf8")
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l.startsWith(`${name}=`));
      const value = line?.slice(name.length + 1).replace(/^["']|["']$/g, "");
      if (value) return value;
    } catch {
      // no .env there
    }
  }
  return undefined;
}

/**
 * Writes a file whole or not at all: a crash or power cut mid-write would leave
 * a cut-off file that reads as "nothing saved", and the next save then replaces
 * everything that was in it.
 */
export function writeFileAtomic(file: string, data: string): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
