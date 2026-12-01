import os from "os";
import path from "path";
import { describe, expect, it } from "vitest";
import { rekordboxDir } from "@backend/nest/features/rekordbox-db/rekordbox-paths";

describe("rekordboxDir", () => {
  it("is ~/Library/Pioneer/rekordbox on macOS, not under Application Support", () => {
    expect(rekordboxDir("darwin")).toBe(path.join(os.homedir(), "Library", "Pioneer", "rekordbox"));
  });

  it("is %APPDATA%\\Pioneer\\rekordbox on Windows", () => {
    const before = process.env.APPDATA;
    process.env.APPDATA = path.join("C:", "Users", "dj", "AppData", "Roaming");
    try {
      expect(rekordboxDir("win32")).toBe(path.join(process.env.APPDATA, "Pioneer", "rekordbox"));
    } finally {
      if (before === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = before;
    }
  });
});
