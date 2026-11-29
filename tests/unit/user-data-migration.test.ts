import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { moveLegacyUserData } from "../../src/backend/user-data-migration";

const roots: string[] = [];
function dirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-migrate-"));
  roots.push(root);
  return { legacy: path.join(root, "electron-trpc-react"), current: path.join(root, "LEDroom") };
}
function write(file: string, text = "x") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

describe("moveLegacyUserData", () => {
  it("moves the old folder's data over, keeping what Electron already made", () => {
    const { legacy, current } = dirs();
    write(path.join(legacy, "ledroom-sets.db"), "sets");
    write(path.join(legacy, "Local Storage", "leveldb", "000003.log"), "prefs");
    write(path.join(legacy, "Crashpad", "old"), "old");
    write(path.join(current, "Crashpad", "new"), "new");

    expect(moveLegacyUserData(legacy, current).sort()).toEqual([
      "Local Storage",
      "ledroom-sets.db"
    ]);
    expect(fs.readFileSync(path.join(current, "ledroom-sets.db"), "utf8")).toBe("sets");
    expect(fs.existsSync(path.join(current, "Local Storage", "leveldb", "000003.log"))).toBe(true);
    expect(fs.existsSync(path.join(current, "Crashpad", "new"))).toBe(true);
    expect(fs.existsSync(path.join(legacy, "ledroom-sets.db"))).toBe(false);
  });

  it("does nothing once the new folder has data, or without old data", () => {
    const a = dirs();
    write(path.join(a.legacy, "ledroom-sets.db"), "old");
    write(path.join(a.current, "ledroom-timeline.db"), "new");
    expect(moveLegacyUserData(a.legacy, a.current)).toEqual([]);
    expect(fs.existsSync(path.join(a.legacy, "ledroom-sets.db"))).toBe(true);

    const b = dirs();
    expect(moveLegacyUserData(b.legacy, b.current)).toEqual([]);
    expect(fs.existsSync(b.current)).toBe(false);
  });

  it("does nothing when both are the same folder", () => {
    const { legacy } = dirs();
    write(path.join(legacy, "ledroom-sets.db"));
    expect(moveLegacyUserData(legacy, legacy)).toEqual([]);
  });

  it("never moves the real data into a --user-data-dir folder elsewhere (e2e runs)", () => {
    const { legacy } = dirs();
    write(path.join(legacy, "ledroom-sets.db"), "real");
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-e2e-"));
    roots.push(elsewhere);
    expect(moveLegacyUserData(legacy, path.join(elsewhere, "profile"))).toEqual([]);
    expect(fs.readFileSync(path.join(legacy, "ledroom-sets.db"), "utf8")).toBe("real");
  });
});
