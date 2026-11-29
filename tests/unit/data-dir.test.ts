import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Loads data-dir.ts with `electron` replaced (undefined: as outside the app). */
async function load(app?: { isPackaged: boolean }) {
  vi.resetModules();
  vi.doMock("electron", () => ({
    app: app && { ...app, getPath: (name: string) => path.join("C:", "Users", "me", name) }
  }));
  // the module loads electron with require(), which vi.doMock does not reach
  const Module = (await import("module")).default as unknown as {
    prototype: { require: (id: string) => unknown };
  };
  const original = Module.prototype.require;
  vi.spyOn(Module.prototype, "require").mockImplementation(function (this: unknown, id: string) {
    if (id === "electron")
      return {
        app: app && { ...app, getPath: (name: string) => path.join("C:", "Users", "me", name) }
      };
    return original.call(this, id);
  });
  return import("@backend/nest/features/song-analysis/data-dir");
}

const userData = path.join("C:", "Users", "me", "userData");

describe("where the app's own files are", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock("electron");
    delete process.env.LEDROOM_DATA_DIR;
  });

  it("outside the app (tests, tools): the working directory", async () => {
    const { appFileRoots, analysisDir } = await load();
    expect(appFileRoots()).toEqual([process.cwd()]);
    expect(analysisDir()).toBe(path.join(process.cwd(), "analysis-import"));
  });

  it("while developing: the repo first, then the app data folder", async () => {
    const { appFileRoots, analysisDir } = await load({ isPackaged: false });
    expect(appFileRoots()).toEqual([process.cwd(), userData]);
    expect(analysisDir()).toBe(path.join(process.cwd(), "analysis-import"));
  });

  it("installed: the app data folder only, whatever the working directory", async () => {
    const { appFileRoots, analysisDir } = await load({ isPackaged: true });
    expect(appFileRoots()).toEqual([userData]);
    expect(analysisDir()).toBe(path.join(userData, "analysis-import"));
  });

  it("LEDROOM_DATA_DIR overrides the folder", async () => {
    process.env.LEDROOM_DATA_DIR = path.join("D:", "shows");
    const { analysisDir } = await load({ isPackaged: true });
    expect(analysisDir()).toBe(path.join("D:", "shows"));
  });
});
