import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** master.db files that open: everything else fails like a missing or wrong file. */
const good = vi.hoisted(() => new Set<string>());
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "" } }));
vi.mock("@backend/nest/features/rekordbox-db/rekordbox-db.repository", () => ({
  checkMasterDb: async (file: string) => {
    if (!good.has(file)) throw new Error("SQLITE_CANTOPEN");
  }
}));

const { AppConfigService } = await import("@backend/nest/features/app-config/app-config.service");
const { setSavedFolders } = await import("@backend/nest/features/app-config/folders");
const { InMemoryTimelineRepository } =
  await import("@backend/nest/features/led/timeline.repository");
const { masterDbPath, defaultRekordboxDir } =
  await import("@backend/nest/features/rekordbox-db/rekordbox-paths");
const { analysisDir } = await import("@backend/nest/features/song-analysis/data-dir");

let root: string;
let store: InstanceType<typeof InMemoryTimelineRepository>;
const reopen = vi.fn(async () => undefined);

function makeService(requestsSetUp = false, outDirSavedThisRun = false) {
  return new AppConfigService(
    store,
    { reopen } as never,
    { isSetUp: () => requestsSetUp, outDirSavedThisRun } as never
  );
}

describe("AppConfigService", () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "app-config-"));
    store = new InMemoryTimelineRepository();
    good.clear();
    reopen.mockClear();
    setSavedFolders({});
    delete process.env.LEDROOM_REKORDBOX_DB;
    delete process.env.LEDROOM_DATA_DIR;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    setSavedFolders({});
    delete process.env.LEDROOM_REKORDBOX_DB;
    delete process.env.LEDROOM_DATA_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("first launch: nothing set up, the welcome screen shows", async () => {
    const service = makeService();
    await service.onModuleInit();
    expect(service.status()).toMatchObject({
      rekordbox: false,
      requests: false,
      firstLaunch: true
    });
    service.welcomeSeen();
    expect(service.status().firstLaunch).toBe(false);
  });

  it("LEDROOM_PREVIEW_SETUP shows the first-run flow without touching the saved setup", async () => {
    vi.stubEnv("LEDROOM_PREVIEW_SETUP", "1");
    const dir = path.join(root, "rekordbox");
    fs.mkdirSync(dir);
    good.add(path.join(dir, "master.db"));
    store.saveAppData("folders", { rekordboxDir: dir });
    store.saveAppData("welcomeSeen", true);
    const service = makeService(true);
    await service.onModuleInit();
    expect(service.status()).toMatchObject({
      rekordbox: false,
      requests: false,
      firstLaunch: true,
      preview: true
    });
    service.welcomeSeen();
    await service.save({ rekordboxDir: dir });
    expect(service.status()).toMatchObject({ rekordbox: true, firstLaunch: false });
    expect(store.getAppData("folders")).toMatchObject({ rekordboxDir: dir });
  });

  it("saves rekordbox's default folder when its master.db opens (installs from before)", async () => {
    good.add(path.join(defaultRekordboxDir(), "master.db"));
    const service = makeService();
    await service.onModuleInit();
    expect(service.status().rekordbox).toBe(true);
    expect(store.getAppData("folders")).toMatchObject({ rekordboxDir: defaultRekordboxDir() });
  });

  it("never saves a folder over a test's LEDROOM_REKORDBOX_DB copy", async () => {
    good.add(path.join(defaultRekordboxDir(), "master.db"));
    process.env.LEDROOM_REKORDBOX_DB = path.join(root, "copy", "master.db");
    const service = makeService();
    await service.onModuleInit();
    expect(store.getAppData("folders")).toBeNull();
    expect(service.status().rekordbox).toBe(true);
    expect(masterDbPath()).toBe(process.env.LEDROOM_REKORDBOX_DB);
  });

  it("a saved folder wins over the environment, and reopens the library", async () => {
    const dir = path.join(root, "rb");
    good.add(path.join(dir, "master.db"));
    process.env.LEDROOM_DATA_DIR = path.join(root, "env-analysis");
    const service = makeService();
    await service.onModuleInit();
    const analysis = path.join(root, "analysis");
    const status = await service.save({ rekordboxDir: dir, analysisDir: analysis });
    expect(status.folders).toEqual({ rekordboxDir: dir, analysisDir: analysis });
    expect(fs.existsSync(analysis)).toBe(true); // created
    expect(analysisDir()).toBe(analysis);
    expect(masterDbPath()).toBe(path.join(dir, "master.db"));
    expect(reopen).toHaveBeenCalledOnce();

    // the next start reads it back
    setSavedFolders({});
    await makeService().onModuleInit();
    expect(masterDbPath()).toBe(path.join(dir, "master.db"));
  });

  it("refuses a folder without a readable master.db and keeps the old one", async () => {
    const service = makeService();
    await service.onModuleInit();
    await expect(service.save({ rekordboxDir: path.join(root, "empty") })).rejects.toThrow(
      /No rekordbox library/
    );
    expect(service.status().rekordbox).toBe(false);
    expect(store.getAppData("folders")).toBeNull();
  });

  it("picking only the rekordbox folder keeps the analysis folder in use", async () => {
    const dir = path.join(root, "rb");
    good.add(path.join(dir, "master.db"));
    const service = makeService();
    await service.onModuleInit();
    const before = analysisDir();
    await service.save({ rekordboxDir: dir });
    expect(store.getAppData("folders")).toEqual({ rekordboxDir: dir, analysisDir: before });
  });

  it("not a first launch once shows or devices were made", async () => {
    store.upsertDevice({ name: "Strip", host: "10.0.0.2" } as never);
    const service = makeService(true);
    await service.onModuleInit();
    expect(service.status()).toMatchObject({ firstLaunch: false, requests: true });
  });
});
