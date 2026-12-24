import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  compareVersions,
  findRekordboxDir,
  stemMixerStatus
} from "../../src/backend/nest/features/dependencies/stemmixer";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-deps-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("rekordbox folders", () => {
  it("sorts versions newest first", () => {
    expect(["7.1.4", "7.2.20", "7.2.9"].sort(compareVersions)).toEqual([
      "7.2.20",
      "7.2.9",
      "7.1.4"
    ]);
  });

  it("picks 7.2.20 also beside a newer one, else the newest that has rekordbox.exe", () => {
    for (const v of ["7.1.4", "7.2.19", "7.2.20", "7.3.0", "7.4.0"])
      fs.mkdirSync(path.join(tmp, `rekordbox ${v}`));
    for (const v of ["7.1.4", "7.2.19", "7.3.0"])
      fs.writeFileSync(path.join(tmp, `rekordbox ${v}`, "rekordbox.exe"), "");
    expect(findRekordboxDir(tmp)?.version).toBe("7.3.0");
    fs.writeFileSync(path.join(tmp, "rekordbox 7.2.20", "rekordbox.exe"), "");
    expect(findRekordboxDir(tmp)).toEqual({
      path: path.join(tmp, "rekordbox 7.2.20"),
      version: "7.2.20"
    });
    expect(findRekordboxDir(path.join(tmp, "none"))).toBeNull();
  });
});

describe("stemMixerStatus (Windows)", () => {
  const rekordbox = (version: string) => {
    const dir = path.join(tmp, `rekordbox ${version}`);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "rekordbox.exe"), "");
    vi.stubEnv("REKORDBOX_DIR", dir);
    return dir;
  };

  it.each(["7.1.4", "7.2.19"])("flags another rekordbox version (%s)", async (version) => {
    rekordbox(version);
    expect(await stemMixerStatus("win32")).toMatchObject({
      rekordbox: { version },
      supported: false,
      installed: false
    });
  });

  it("sees the proxy version.dll next to rekordbox.exe", async () => {
    const dir = rekordbox("7.2.20");
    expect((await stemMixerStatus("win32")).installed).toBe(false);
    fs.writeFileSync(path.join(dir, "version.dll"), "");
    expect(await stemMixerStatus("win32")).toMatchObject({ supported: true, installed: true });
  });

  it("is not available on Linux", async () => {
    expect((await stemMixerStatus("linux")).available).toBe(false);
  });
});
