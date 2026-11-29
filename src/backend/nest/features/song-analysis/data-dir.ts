import path from "path";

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
 * The folder for the songs' analysis files (AudioMuse export, stems, mix bands,
 * section marks, AI history): LEDROOM_DATA_DIR, else `analysis-import` in the
 * repo while developing, in the user's app data folder once installed.
 */
export function analysisDir(): string {
  return process.env.LEDROOM_DATA_DIR ?? path.join(appFileRoots()[0], "analysis-import");
}
