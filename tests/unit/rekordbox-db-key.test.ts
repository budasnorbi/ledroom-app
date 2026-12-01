import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rekordboxDbKey } from "@backend/nest/features/rekordbox-db/rekordbox-db.repository";

const NAME = "MAIN_VITE_REKORDBOX_DB_DECRYPT_KEY";
const KEY = "ab".repeat(32);

describe("rekordboxDbKey", () => {
  let dir: string;
  const saved = process.env[NAME];

  beforeEach(() => {
    // an empty working directory: the repo's own .env must not leak into the test
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-key-"));
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    delete process.env[NAME];
  });

  afterEach(() => {
    if (saved === undefined) delete process.env[NAME];
    else process.env[NAME] = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("takes the key from the environment", () => {
    process.env[NAME] = KEY;
    expect(rekordboxDbKey(undefined)).toBe(KEY);
  });

  it("falls back to the key built into the app (installed, no .env)", () => {
    expect(rekordboxDbKey(KEY)).toBe(KEY);
  });

  it("lets a run-time setting override the built-in key", () => {
    process.env[NAME] = "cd".repeat(32);
    expect(rekordboxDbKey(KEY)).toBe("cd".repeat(32));
  });

  it("takes the key from .env, quoted or not", () => {
    fs.writeFileSync(path.join(dir, ".env"), `OTHER=1\n${NAME}="${KEY}"\n`);
    expect(rekordboxDbKey(undefined)).toBe(KEY);
  });

  it("says which setting is missing", () => {
    expect(() => rekordboxDbKey(undefined)).toThrow(`${NAME} is not set`);
  });

  it("refuses anything but 64 hex digits (it is pasted into a PRAGMA)", () => {
    process.env[NAME] = `${KEY.slice(0, 60)}'; --`;
    expect(() => rekordboxDbKey(undefined)).toThrow("64-digit hex");
    expect(() => rekordboxDbKey("not-a-key")).toThrow("64-digit hex");
  });
});
