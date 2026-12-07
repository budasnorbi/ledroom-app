import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DigestDb, toSeed } from "@backend/nest/features/remix-digest/digest.db";
import {
  defaultConfig,
  HARD_DAILY_CAP,
  type FeedInput
} from "@backend/nest/features/remix-digest/digest.schemas";
import { FeedbackService } from "@backend/nest/features/remix-digest/feed/feedback.service";
import {
  RankingService,
  seedLabel
} from "@backend/nest/features/remix-digest/feed/ranking.service";
import { PRIORITY, SeedsService } from "@backend/nest/features/remix-digest/seeds/seeds.service";
import { RemovedSongsService } from "@backend/nest/features/remix-digest/feed/removed-songs.service";
import { weightKeys } from "@backend/nest/features/remix-digest/lib/weights";
import type { SettingsService } from "@backend/nest/features/remix-digest/settings/settings.service";
import {
  BudgetExceededError,
  BudgetService
} from "@backend/nest/features/remix-digest/soundcloud/budget.service";

const dbs: DigestDb[] = [];
const dirs: string[] = [];
const openDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "digest-feed-"));
  dirs.push(dir);
  const db = DigestDb.open(path.join(dir, "digest.db"));
  dbs.push(db);
  return db;
};
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const DAY = 86_400_000;
const addSeed = (
  db: DigestDb,
  normKey: string,
  s: { artist?: string; title?: string; originalKey?: string | null } = {}
) => {
  const { artist = "Artist", title = "Song", originalKey = null } = s;
  db.run(
    `INSERT INTO "Seed" (kind, artist, title, query, normKey, source, originalKey, active, nextSearchAt, createdAt)
     VALUES ('song', ?, ?, ?, ?, 'manual', ?, 1, ?, ?)`,
    artist,
    title,
    `${artist} ${title}`,
    normKey,
    originalKey,
    new Date(Date.now() + 30 * DAY),
    new Date()
  );
  return db.get<{ id: number }>(`SELECT id FROM "Seed" WHERE normKey = ?`, normKey)!.id;
};
type TrackFields = {
  title?: string;
  state?: string;
  seedId?: number | null;
  plays?: number;
  genre?: string | null;
  remixer?: string | null;
  uploaderId?: string;
  camelotKey?: string | null;
  ageDays?: number;
};
const addTrack = (db: DigestDb, id: string, f: TrackFields = {}) =>
  db.run(
    `INSERT INTO "Track" (id, title, uploader, uploaderId, permalinkUrl, genre, durationMs, uploadedAt, firstSeenAt,
       type, remixer, camelotKey, downloadUrl, downloadSource, state, plays, seedId)
     VALUES (?, ?, 'up', ?, 'https://x', ?, 200000, ?, ?, 'remix', ?, ?, '', 'none', ?, ?, ?)`,
    id,
    f.title ?? "Song (X Remix)",
    f.uploaderId ?? "u1",
    f.genre ?? null,
    new Date(Date.now() - (f.ageDays ?? 10) * DAY),
    new Date(),
    f.remixer ?? null,
    f.camelotKey ?? null,
    f.state ?? "new",
    f.plays ?? 0,
    f.seedId ?? null
  );
const stateOf = (db: DigestDb, id: string) =>
  db.get<{ state: string }>(`SELECT state FROM "Track" WHERE id = ?`, id)!.state;
const seedActive = (db: DigestDb, id: number) =>
  db.get<{ active: number }>(`SELECT active FROM "Seed" WHERE id = ?`, id)!.active;

describe("weightKeys", () => {
  it("emits remixer, uploader, genre and seed keys, normalized", () => {
    const keys = weightKeys({
      remixer: "  Some DJ ",
      uploader: "Label",
      uploaderId: "42",
      genre: "Tech House",
      seedId: 7,
      seedLabel: "A - B"
    });
    expect(keys.map((k) => k.kind)).toEqual(["remixer", "uploader", "genre", "seed"]);
    expect(keys.find((k) => k.kind === "uploader")).toEqual({
      kind: "uploader",
      key: "42",
      label: "Label"
    });
    expect(keys.find((k) => k.kind === "seed")).toEqual({ kind: "seed", key: "7", label: "A - B" });
  });

  it("always has the uploader, skips empty remixer/genre, labels unnamed seeds", () => {
    const keys = weightKeys({
      remixer: null,
      uploader: "U",
      uploaderId: "1",
      genre: "  ",
      seedId: 0
    });
    expect(keys.map((k) => k.kind)).toEqual(["uploader", "seed"]);
    expect(keys[1].label).toBe("seed #0");
  });
});

describe("seedLabel", () => {
  it("prefers artist - title, falls back to the query, null without a seed", () => {
    expect(seedLabel({ artist: "A", title: "B", query: "q" })).toBe("A - B");
    expect(seedLabel({ artist: null, title: "B", query: "q" })).toBe("q");
    expect(seedLabel(null)).toBeNull();
  });
});

describe("BudgetService", () => {
  const budget = (db: DigestDb, dailyBudget: number) =>
    new BudgetService(db, { get: () => ({ dailyBudget }) } as unknown as SettingsService);

  it("counts requests per day and throws once the limit is used up", () => {
    const b = budget(openDb(), 2);
    b.consume();
    b.consume();
    expect(b.used()).toBe(2);
    expect(b.remaining()).toBe(0);
    expect(() => b.consume()).toThrow(BudgetExceededError);
    expect(b.used()).toBe(2);
  });

  it("never allows more than the hard cap", () => {
    expect(budget(openDb(), HARD_DAILY_CAP + 100).limit()).toBe(HARD_DAILY_CAP);
  });
});

describe("RemovedSongsService", () => {
  it("hides only new tracks and pauses the seed, restore undoes both", () => {
    const db = openDb();
    const seedId = addSeed(db, "artist song");
    addTrack(db, "t1", { seedId });
    addTrack(db, "t2", { state: "liked", seedId });
    const svc = new RemovedSongsService(db);

    svc.remove({ key: "seed:artist song", label: "Artist - Song", trackIds: ["t1", "t2"] });
    expect(stateOf(db, "t1")).toBe("removed");
    expect(stateOf(db, "t2")).toBe("liked");
    expect(seedActive(db, seedId)).toBe(0);
    expect(db.get<{ title: string }>(`SELECT title FROM "RemovedSong"`)!.title).toBe("Song");

    svc.restore("seed:artist song");
    expect(stateOf(db, "t1")).toBe("new");
    expect(stateOf(db, "t2")).toBe("liked");
    expect(seedActive(db, seedId)).toBe(1);
    expect(db.all(`SELECT * FROM "RemovedSong"`)).toEqual([]);
  });

  it("removes a non-seed group and rejects restoring an unknown key", () => {
    const db = openDb();
    addTrack(db, "t1");
    const svc = new RemovedSongsService(db);
    svc.remove({ key: "song:x", label: "Artist - Song (X Remix)", trackIds: ["t1"] });
    expect(stateOf(db, "t1")).toBe("removed");
    expect(() => svc.restore("nope")).toThrow("not in the removed list");
  });
});

describe("RankingService.feed", () => {
  const MIN = 100;
  const ranking = (db: DigestDb) =>
    new RankingService(db, {
      config: () => ({ ...defaultConfig, minPlays: MIN })
    } as unknown as SettingsService);
  const feedIds = (db: DigestDb, input: FeedInput = {}) =>
    ranking(db)
      .feed(input)
      .groups.flatMap((g) => g.items.map((i) => i.id));

  it("lists only unrated tracks above the play minimum", () => {
    const db = openDb();
    addTrack(db, "ok", { title: "Alpha - Blue Night (A Remix)", plays: MIN + 1 });
    addTrack(db, "low", { title: "Beta - Red Morning (B Remix)", plays: MIN });
    addTrack(db, "rated", { title: "Gamma - Cold Rain (C Remix)", plays: 5000, state: "liked" });
    const res = ranking(db).feed({});
    expect(res.groups.flatMap((g) => g.items.map((i) => i.id))).toEqual(["ok"]);
    expect(res.tracks).toBe(1);
  });

  it("ranks songs by plays per day, lifted by taste weights", () => {
    const db = openDb();
    addTrack(db, "busy", {
      title: "Alpha - Blue Night (A Remix)",
      plays: 10_000,
      uploaderId: "u1"
    });
    addTrack(db, "quiet", {
      title: "Beta - Red Morning (B Remix)",
      plays: 2_000,
      uploaderId: "u2"
    });
    expect(feedIds(db)).toEqual(["busy", "quiet"]);

    db.run(
      `INSERT INTO "TasteWeight" (kind, key, label, weight) VALUES ('uploader', 'u2', 'Fav', 8)`
    );
    const res = ranking(db).feed({});
    expect(res.groups.flatMap((g) => g.items.map((i) => i.id))).toEqual(["quiet", "busy"]);
    const quiet = res.groups[0].items[0];
    expect(quiet.tasteMultiplier).toBe(3); // clamped
    expect(quiet.reasons).toEqual(["uploader Fav +8"]);
  });

  it("orders songs by newest upload when asked", () => {
    const db = openDb();
    addTrack(db, "old", { title: "Alpha - Blue Night (A Remix)", plays: 50_000, ageDays: 30 });
    addTrack(db, "new", { title: "Beta - Red Morning (B Remix)", plays: 500, ageDays: 2 });
    expect(feedIds(db, { order: "newest" })).toEqual(["new", "old"]);
  });

  it("searches every word and filters by genre, counting genres over the search", () => {
    const db = openDb();
    addTrack(db, "a", { title: "Alpha - Blue Night (A Remix)", plays: 500, genre: "House" });
    addTrack(db, "b", { title: "Beta - Blue Morning (B Remix)", plays: 500, genre: "house " });
    addTrack(db, "c", { title: "Gamma - Blue Rain (C Remix)", plays: 500, genre: "Techno" });
    addTrack(db, "d", { title: "Delta - Red Sky (D Remix)", plays: 500 });

    const res = ranking(db).feed({ q: "blue" });
    expect(res.tracks).toBe(3);
    expect(res.genres).toEqual([
      { key: "house", label: "House", count: 2 },
      { key: "techno", label: "Techno", count: 1 }
    ]);
    expect(feedIds(db, { q: "blue night" })).toEqual(["a"]);
    expect(feedIds(db, { genre: "HOUSE" }).sort()).toEqual(["a", "b"]);
    expect(feedIds(db, { genre: "" })).toEqual(["d"]);
  });

  it("filters by Camelot key, title key first, then the seed's key", () => {
    const db = openDb();
    const seedId = addSeed(db, "alpha blue night", {
      artist: "Alpha",
      title: "Blue Night",
      originalKey: "8A"
    });
    addTrack(db, "titled", {
      title: "Alpha - Blue Night (A Remix)",
      plays: 500,
      seedId,
      camelotKey: "9A"
    });
    addTrack(db, "seeded", { title: "Alpha - Blue Night (B Remix)", plays: 500, seedId });
    expect(feedIds(db, { keys: ["9a"] })).toEqual(["titled"]);
    expect(feedIds(db, { keys: ["8A"] })).toEqual(["seeded"]);
    const item = ranking(db).feed({ keys: ["8A"] }).groups[0].items[0];
    expect(item.camelot).toEqual({ key: "8A", fromTitle: false });
  });

  it("caps the groups at the limit but reports the total", () => {
    const db = openDb();
    addTrack(db, "a", { title: "Alpha - Blue Night (A Remix)", plays: 500 });
    addTrack(db, "b", { title: "Beta - Red Morning (B Remix)", plays: 500 });
    const res = ranking(db).feed({ limit: 1 });
    expect(res.groups).toHaveLength(1);
    expect(res.total).toBe(2);
  });

  it("keeps removed songs out, including versions found later", () => {
    const db = openDb();
    addTrack(db, "a", { title: "Alpha - Blue Night (A Remix)", plays: 500 });
    addTrack(db, "b", { title: "Beta - Red Morning (B Remix)", plays: 500 });
    new RemovedSongsService(db).remove({
      key: "song:blue",
      label: "Alpha - Blue Night",
      trackIds: ["a"]
    });
    addTrack(db, "later", { title: "Alpha - Blue Night (Z Remix)", plays: 500 });
    expect(feedIds(db)).toEqual(["b"]);
  });

  it("hides a song once it has enough liked versions", () => {
    const db = openDb();
    const seedId = addSeed(db, "alpha blue night", { artist: "Alpha", title: "Blue Night" });
    addTrack(db, "l1", { title: "Alpha - Blue Night (A Remix)", state: "liked", seedId });
    addTrack(db, "open", { title: "Alpha - Blue Night (C Remix)", plays: 500, seedId });
    addTrack(db, "other", { title: "Beta - Red Morning (B Remix)", plays: 500 });
    expect(feedIds(db).sort()).toEqual(["open", "other"]);
    expect(ranking(db).hiddenAfterLike("l1")).toEqual([]);

    addTrack(db, "l2", { title: "Alpha - Blue Night (B Remix)", state: "liked", seedId });
    expect(feedIds(db)).toEqual(["other"]);
    expect(ranking(db).hiddenAfterLike("l2")).toEqual(["open"]);
  });
});

describe("FeedbackService.rate", () => {
  const setup = () => {
    const db = openDb();
    const seeds = {
      byId: (id: number) => {
        const r = db.get(`SELECT * FROM "Seed" WHERE id = ?`, id);
        return r ? toSeed(r) : null;
      },
      upsertSongSeed: vi.fn(async () => null),
      expandSimilar: vi.fn(async () => {})
    };
    return { db, seeds, svc: new FeedbackService(db, seeds as unknown as SeedsService) };
  };
  const weight = (db: DigestDb, kind: string, key: string) =>
    db.get<{ weight: number }>(
      `SELECT weight FROM "TasteWeight" WHERE kind = ? AND key = ?`,
      kind,
      key
    )?.weight ?? 0;
  const counts = (db: DigestDb, id: number) =>
    db.get<{ likes: number; skips: number }>(`SELECT likes, skips FROM "Seed" WHERE id = ?`, id);

  it("moves weights on like, skip and undo, but skips never count against the seed", () => {
    const { db, svc } = setup();
    const seedId = addSeed(db, "alpha blue night", { artist: "Alpha", title: "Blue Night" });
    addTrack(db, "t", {
      title: "Alpha - Blue Night (DJ A Remix)",
      remixer: "DJ A",
      genre: "House",
      seedId
    });

    svc.rate("t", "like");
    expect(weight(db, "remixer", "dj a")).toBe(1);
    expect(weight(db, "uploader", "u1")).toBe(1);
    expect(weight(db, "genre", "house")).toBe(1);
    expect(weight(db, "seed", String(seedId))).toBe(1);
    expect(counts(db, seedId)).toEqual({ likes: 1, skips: 0 });
    expect(stateOf(db, "t")).toBe("liked");

    svc.rate("t", "skip");
    expect(weight(db, "uploader", "u1")).toBe(-1);
    expect(weight(db, "seed", String(seedId))).toBe(0);
    expect(counts(db, seedId)).toEqual({ likes: 0, skips: 1 });

    svc.rate("t", "new");
    expect(svc.weights()).toEqual([]);
    expect(counts(db, seedId)).toEqual({ likes: 0, skips: 0 });
    expect(
      db.get<{ ratedAt: unknown }>(`SELECT ratedAt FROM "Track" WHERE id = 't'`)!.ratedAt
    ).toBeNull();
  });

  it("does nothing when the rating does not change, and rejects unknown tracks", () => {
    const { db, svc } = setup();
    addTrack(db, "t", { state: "skipped" });
    svc.rate("t", "skip");
    expect(svc.weights()).toEqual([]);
    expect(() => svc.rate("missing", "like")).toThrow("not found");
  });

  it("a like promotes the song seed and pulls similar songs", async () => {
    const { db, seeds, svc } = setup();
    const seedId = addSeed(db, "alpha blue night", { artist: "Alpha", title: "Blue Night" });
    addTrack(db, "t", { title: "Alpha - Blue Night (A Remix)", seedId });
    svc.rate("t", "like");
    await vi.waitFor(() => expect(seeds.expandSimilar).toHaveBeenCalled());
    const seed = seeds.byId(seedId)!;
    expect(seed.source).toBe("liked");
    expect(seed.priority).toBe(PRIORITY.liked);
    expect(seed.nextSearchAt.getTime()).toBeLessThanOrEqual(Date.now() + 7 * DAY);
    expect(seeds.upsertSongSeed).not.toHaveBeenCalled();
  });

  it("a like without a seed makes the original song a seed", async () => {
    const { db, seeds, svc } = setup();
    addTrack(db, "t", { title: "Alpha - Blue Night (A Remix)" });
    svc.rate("t", "like");
    await vi.waitFor(() =>
      expect(seeds.upsertSongSeed).toHaveBeenCalledWith(
        "Alpha",
        "Blue Night",
        "liked",
        PRIORITY.liked
      )
    );
    svc.resetWeights();
    expect(svc.weights()).toEqual([]);
  });
});

describe("RankingService version order", () => {
  it("puts the most played version of a song first by default", () => {
    const db = openDb();
    const seedId = addSeed(db, "alpha blue night", { artist: "Alpha", title: "Blue Night" });
    addTrack(db, "mid", {
      title: "Alpha - Blue Night (A Remix)",
      plays: 5_000,
      seedId,
      ageDays: 5
    });
    addTrack(db, "top", {
      title: "Alpha - Blue Night (B Remix)",
      plays: 90_000,
      seedId,
      ageDays: 60
    });
    addTrack(db, "low", { title: "Alpha - Blue Night (C Remix)", plays: 500, seedId, ageDays: 1 });
    const svc = new RankingService(db, {
      config: () => ({ ...defaultConfig, minPlays: 100 })
    } as unknown as SettingsService);
    const ids = (versions?: "plays" | "newest") =>
      svc.feed({ versions }).groups[0].items.map((i) => i.id);
    expect(ids()).toEqual(["top", "mid", "low"]);
    expect(ids("newest")).toEqual(["low", "mid", "top"]);
  });
});

describe("SeedsService.pickSeeds", () => {
  it("takes only each bucket's quota of due seeds, never the whole budget", async () => {
    const db = openDb();
    const add = (normKey: string, source: string, dueInDays = -1) =>
      db.run(
        `INSERT INTO "Seed" (kind, query, normKey, source, active, nextSearchAt, createdAt)
         VALUES ('song', ?, ?, ?, 1, ?, ?)`,
        normKey,
        normKey,
        source,
        new Date(Date.now() + dueInDays * DAY),
        new Date()
      );
    for (let i = 0; i < 5; i++) add(`b${i}`, "billboard");
    for (let i = 0; i < 5; i++) add(`l${i}`, "liked");
    add("later", "liked", 3);
    const seeds = new SeedsService(db, {} as SettingsService, {} as never);
    const quotas = { chart: 0, liked: 2, historic: 3, genre: 1 };
    const s = { quotas } as Parameters<SeedsService["pickSeeds"]>[1];

    const picked = await seeds.pickSeeds(200, s);
    expect(picked.map((p) => p.source).sort()).toEqual([
      "billboard",
      "billboard",
      "billboard",
      "liked",
      "liked"
    ]);
    expect((await seeds.pickSeeds(4, s)).length).toBe(4);
  });
});
