import { app } from "electron";
import { autoUpdater } from "electron-updater";

/** Where releases are published (electron-builder.yml `publish`). */
const RELEASES = { provider: "github", owner: "budasnorbi", repo: "ledroom-app" } as const;

/**
 * Installed Windows builds update themselves from the repo's GitHub releases:
 * downloaded in the background, installed when the app quits. The repo is
 * private, so the build carries a read-only token (MAIN_VITE_UPDATE_TOKEN in
 * .env at build time); builds without one don't check. macOS is left out:
 * Squirrel.Mac only updates signed apps.
 */
export function startAutoUpdate(): void {
  const token = typeof __UPDATE_TOKEN__ === "string" ? __UPDATE_TOKEN__ : "";
  if (!app.isPackaged || process.platform !== "win32" || !token) return;
  autoUpdater.setFeedURL({ ...RELEASES, private: true, token });
  autoUpdater.on("error", (err) => console.warn(`[update] ${err.message}`));
  // a failed check (offline, token expired) only logs: the app works without updates
  autoUpdater.checkForUpdatesAndNotify().catch(() => undefined);
}

/**
 * Opens LEDroom again once it has quit. A downloaded update waits for the next quit: its
 * installer would close the LEDroom just opened.
 */
export function relaunch(): void {
  autoUpdater.autoInstallOnAppQuit = false;
  app.relaunch();
}
