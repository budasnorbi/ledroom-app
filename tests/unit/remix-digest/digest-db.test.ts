import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { DigestDb, toSeed } from "@backend/nest/features/remix-digest/digest.db";
import { defaultSettings } from "@backend/nest/features/remix-digest/digest.schemas";
import { parseSettings } from "@backend/nest/features/remix-digest/settings/settings.service";

const dirs: string[] = [];
const tmpFile = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "digest-db-"));
  dirs.push(dir);
  return path.join(dir, "digest.db");
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const columns = (db: DigestDb, table: string) =>
  db.all<{ name: string }>(`PRAGMA table_info("${table}")`).map((c) => c.name);

describe("DigestDb", () => {
  it("creates the schema on a new file and opens it again", () => {
    const file = tmpFile();
    const db = DigestDb.open(file);
    expect(columns(db, "Seed")).toContain("originalKey");
    db.close();
    const again = DigestDb.open(file);
    expect(columns(again, "Track")).toContain("camelotKey");
    again.close();
  });

  it("stores Dates and booleans as epoch ms and 0/1 and reads them back", () => {
    const db = DigestDb.open(tmpFile());
    const at = new Date("2026-12-06T10:00:00Z");
    db.run(
      `INSERT INTO "Seed" (kind, query, normKey, source, active, nextSearchAt, createdAt)
       VALUES ('genre', 'x', 'genre:x', 'genre', ?, ?, ?)`,
      false,
      at,
      at
    );
    expect(db.get(`SELECT typeof(nextSearchAt) AS t FROM "Seed"`)).toEqual({ t: "integer" });
    const seed = toSeed(db.get(`SELECT * FROM "Seed"`)!);
    expect(seed.active).toBe(false);
    expect(seed.nextSearchAt.toISOString()).toBe(at.toISOString());
    expect(seed.lastSearchedAt).toBeNull();
    db.close();
  });

  it("rolls a failed transaction back, nested ones too", () => {
    const db = DigestDb.open(tmpFile());
    const add = (date: string) =>
      db.run(`INSERT INTO "DailyUsage" (date, requests) VALUES (?, 1)`, date);
    expect(() =>
      db.tx(() => {
        add("a");
        db.tx(() => add("b"));
        throw new Error("boom");
      })
    ).toThrow("boom");
    expect(db.all(`SELECT * FROM "DailyUsage"`)).toHaveLength(0);
    db.tx(() => add("c"));
    expect(db.all(`SELECT * FROM "DailyUsage"`)).toHaveLength(1);
    db.close();
  });
});

describe("pragmas", () => {
  it("keeps foreign keys on", () => {
    const db = DigestDb.open(tmpFile());
    expect(db.get<{ foreign_keys: number }>("PRAGMA foreign_keys")?.foreign_keys).toBe(1);
    db.close();
  });
});

describe("parseSettings", () => {
  it("resets only the invalid field", () => {
    const s = parseSettings({ dailyBudget: 7, minPlays: "lots" });
    expect(s.dailyBudget).toBe(7);
    expect(s.minPlays).toBe(defaultSettings.minPlays);
  });
  it("drops fields that are no longer settings", () => {
    expect(parseSettings({ feedSize: 7 })).toEqual(defaultSettings);
  });
  it("falls back to defaults for non-objects", () => {
    expect(parseSettings(null)).toEqual(defaultSettings);
  });
});
