import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
  userData: "",
  updater: { autoInstallOnAppQuit: true },
  relaunch: vi.fn(),
  quit: vi.fn()
}));
vi.mock("electron-updater", () => ({ autoUpdater: env.updater }));
vi.mock("electron", () => ({
  app: {
    getPath: () => env.userData,
    isPackaged: true,
    relaunch: env.relaunch,
    quit: env.quit
  }
}));

import { BackupService } from "@backend/nest/features/backup/backup.service";

afterEach(() => fs.rmSync(env.userData, { recursive: true, force: true }));

it("restoring a backup leaves a downloaded update for the next quit: its installer would close the LEDroom that opens", async () => {
  env.userData = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-relaunch-"));
  const name = "2026-12-24T10-00-00-000Z";
  fs.mkdirSync(path.join(env.userData, "backups", name), { recursive: true });
  fs.writeFileSync(
    path.join(env.userData, "backups", name, "info.json"),
    JSON.stringify({ songs: 1, sets: 0 })
  );
  await new BackupService().restore(name, false);
  let installs: boolean | null = null; // what electron-updater looks at when the app quits
  env.quit.mockImplementation(() => (installs = env.updater.autoInstallOnAppQuit));
  await vi.waitFor(() => expect(env.quit).toHaveBeenCalled());
  expect(env.relaunch).toHaveBeenCalledOnce();
  expect(installs).toBe(false);
});
