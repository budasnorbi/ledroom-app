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
  });

  it("outside the app (tests, tools): the working directory", async () => {
    const { appFileRoots } = await load();
    expect(appFileRoots()).toEqual([process.cwd()]);
  });

  it("while developing: the repo first, then the app data folder", async () => {
    const { appFileRoots } = await load({ isPackaged: false });
    expect(appFileRoots()).toEqual([process.cwd(), userData]);
  });

  it("installed: the app data folder only, whatever the working directory", async () => {
    const { appFileRoots } = await load({ isPackaged: true });
    expect(appFileRoots()).toEqual([userData]);
  });
});
