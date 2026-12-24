import { RekordboxRepository } from "@backend/nest/features/rekordbox-db/rekordbox-db.repository";
import { TrpcControllerService } from "@backend/nest/features/trpc/trpc.controller";
import sqlite3 from "@journeyapps/sqlcipher";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "ab".repeat(32);

describe("two reads fail while another one already reopened master.db", () => {
  let dir: string;
  let repo: RekordboxRepository;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-reopen-"));
    const file = path.join(dir, "master.db");
    const db = await new Promise<sqlite3.Database>((res, rej) => {
      const d = new sqlite3.Database(file, (e) => (e ? rej(e) : res(d)));
    });
    // djmdCue only: reads of djmdContent / djmdPlaylist fail, as a locked or swapped file makes them
    await new Promise<void>((res, rej) =>
      db.exec(
        `PRAGMA cipher_compatibility = 4; PRAGMA key = '${KEY}';
         CREATE TABLE djmdCue (ContentID TEXT, Kind INT, InMsec INT, Comment TEXT, rb_local_deleted INT);`,
        (e) => (e ? rej(e) : res())
      )
    );
    await new Promise<void>((res) => db.close(() => res()));
    vi.stubEnv("LEDROOM_REKORDBOX_DB", file);
    vi.stubEnv("MAIN_VITE_REKORDBOX_DB_DECRYPT_KEY", KEY);
    repo = new RekordboxRepository();
  });

  afterEach(async () => {
    await repo.onModuleDestroy();
    vi.unstubAllEnvs();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // a leaked connection still holds the file (the bug)
    }
  });

  it("the second failure leaves the new connection alone and does not close the old one twice", async () => {
    const uncaught: Error[] = [];
    const others = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException");
    process.on("uncaughtException", (e) => uncaught.push(e));
    try {
      await repo.getAllHotCueRows(); // connection open
      let retried: Promise<unknown> | undefined;
      const first = repo.getLibraryRows().catch(() => {
        retried = repo.getAllHotCueRows(); // someone reads again right away: a new connection
      });
      const second = repo.getPlaylistTrackRows().catch(() => undefined);
      await Promise.all([first, second]);
      await retried;
      await new Promise((r) => setTimeout(r, 200));
    } finally {
      process.removeAllListeners("uncaughtException");
      for (const l of others) process.on("uncaughtException", l);
    }
    expect(uncaught.map((e) => e.message)).toEqual([]);
  });
});

describe("ledLoadSong", () => {
  it("the song opened last is the one the strips play, however long the first one's files take", async () => {
    let slow!: () => void;
    const loaded: string[] = [];
    const rekordbox = {
      getSongDetails: async (id: string) => {
        if (id === "A") await new Promise<void>((r) => (slow = r));
        return { beatGrid: {}, encoderDelayMs: 0 };
      }
    };
    const led = { loadSong: (id: string) => loaded.push(id), getState: () => ({}) };
    const { caller } = new TrpcControllerService(
      ...([rekordbox, led] as unknown as ConstructorParameters<typeof TrpcControllerService>)
    );
    const a = caller.ledLoadSong({ songId: "A" }); // on a disk that has to spin up
    const b = caller.ledLoadSong({ songId: "B" }); // the DJ picks another one meanwhile
    await b;
    slow();
    await a;
    expect(loaded.at(-1)).toBe("B");
  });
});
