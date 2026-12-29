import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dependenciesStatus } from "../../src/backend/nest/features/dependencies/dependencies";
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

it("ffmpeg counts as found only with ffprobe beside it", async () => {
  vi.stubEnv("PATH", tmp);
  vi.stubEnv("APPDATA", "");
  // the Homebrew folders are always searched on macOS: hide this machine's own tools
  const exists = fs.existsSync;
  vi.spyOn(fs, "existsSync").mockImplementation((p) => String(p).startsWith(tmp) && exists(p));
  const exe = (name: string) => (process.platform === "win32" ? `${name}.exe` : name);
  const found = async () => (await dependenciesStatus()).tools.find((t) => t.id === "ffmpeg")?.path;
  fs.writeFileSync(path.join(tmp, exe("ffmpeg")), "");
  expect(await found()).toBeNull();
  fs.writeFileSync(path.join(tmp, exe("ffprobe")), "");
  expect(await found()).toBe(path.join(tmp, exe("ffmpeg")));
});

it("the folder downloaded tools are to be put in is there", async () => {
  for (const name of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(name, tmp);
  const { binDir } = await dependenciesStatus();
  expect(path.dirname(binDir)).toBe(tmp);
  expect(fs.existsSync(binDir)).toBe(true);
});

describe("stemMixerStatus (Windows)", () => {
  const none = async () => [];
  const rekordbox = (version: string) => {
    const dir = path.join(tmp, `rekordbox ${version}`);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "rekordbox.exe"), "");
    vi.stubEnv("REKORDBOX_DIR", dir);
    return dir;
  };

  it.each(["7.1.4", "7.2.19"])("flags another rekordbox version (%s)", async (version) => {
    rekordbox(version);
    expect(await stemMixerStatus("win32", none)).toMatchObject({
      rekordbox: { version },
      supported: false,
      installed: false
    });
  });

  it("sees the proxy version.dll next to rekordbox.exe", async () => {
    const dir = rekordbox("7.2.20");
    expect((await stemMixerStatus("win32", none)).installed).toBe(false);
    fs.writeFileSync(path.join(dir, "version.dll"), "");
    expect(await stemMixerStatus("win32", none)).toMatchObject({
      supported: true,
      installed: true
    });
  });

  it("finds 7.2.20 wherever Windows says it is, and which one is open", async () => {
    vi.stubEnv("REKORDBOX_DIR", path.join(tmp, "gone")); // over the one in .env
    vi.stubEnv("ProgramFiles", tmp); // the usual place holds only a leftover
    const old = path.join(tmp, "rekordbox", "rekordbox 7.1.4");
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, "rekordbox.exe"), "");
    const known = async () => [
      { path: "D:\\Apps\\rb19", version: "7.2.19", running: true },
      { path: "D:\\Apps\\rb", version: "7.2.20", running: false }
    ];
    expect(await stemMixerStatus("win32", known)).toMatchObject({
      rekordbox: { path: "D:\\Apps\\rb", version: "7.2.20" },
      supported: true,
      running: "7.2.19"
    });
    expect(await stemMixerStatus("win32", none)).toMatchObject({
      rekordbox: { version: "7.1.4" },
      supported: false,
      running: null
    });
  });

  it("is not available on Linux", async () => {
    expect((await stemMixerStatus("linux")).available).toBe(false);
  });
});
