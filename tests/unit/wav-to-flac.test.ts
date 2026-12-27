import sqlite3 from "@journeyapps/sqlcipher";
import { execFileSync } from "child_process";
import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { findTool } from "@backend/nest/features/dependencies/tool-bin";
import { addFlacTag, convertToFlac } from "@backend/nest/features/wav-to-flac/flac";
import {
  readWavSongs,
  renameInAnalysis,
  switchToFlac
} from "@backend/nest/features/wav-to-flac/rekordbox-switch";
import { WavToFlacService } from "@backend/nest/features/wav-to-flac/wav-to-flac.service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rekordbox = vi.hoisted(() => ({ running: false }));
vi.mock("@backend/nest/features/set-builder/rekordbox-sync.service", () => ({
  rekordboxRunning: async () => rekordbox.running,
  backupRekordbox: async (db: string) => {
    const dir = `${db}-backup`;
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
}));

const SCHEMA = `
CREATE TABLE agentRegistry (registry_id VARCHAR(255) PRIMARY KEY, int_1 BIGINT);
CREATE TABLE djmdArtist (ID VARCHAR(255) PRIMARY KEY, Name VARCHAR(255));
CREATE TABLE djmdContent (ID VARCHAR(255) PRIMARY KEY, FolderPath VARCHAR(255), FileNameL VARCHAR(255), Title VARCHAR(255), ArtistID VARCHAR(255), BitRate INTEGER, BitDepth INTEGER, Commnt TEXT, FileType INTEGER, FileSize INTEGER, AnalysisDataPath VARCHAR(255), rb_file_id VARCHAR(255), rb_local_deleted TINYINT(1) DEFAULT 0, rb_local_usn BIGINT, updated_at DATETIME);
CREATE TABLE djmdCue (ID VARCHAR(255) PRIMARY KEY, ContentID VARCHAR(255), InMsec INTEGER, Kind INTEGER);
CREATE TABLE contentFile (ID VARCHAR(255) PRIMARY KEY, ContentID VARCHAR(255), Path VARCHAR(255), Hash VARCHAR(255), Size INTEGER, rb_local_deleted TINYINT(1) DEFAULT 0, rb_local_usn BIGINT, updated_at DATETIME);
INSERT INTO agentRegistry VALUES ('localUpdateCount', 1000);
INSERT INTO djmdArtist VALUES ('ar', 'DJ Ű');
INSERT INTO djmdCue VALUES ('cue', 'song', 1234, 1);
`;
const DAT = "/PIONEER/USBANLZ/abc/ANLZ0000.DAT";
const EX3 = "/PIONEER/USBANLZ/abc/ANLZ0000.3EX";

const tag = (name: string, head: Buffer, body: Buffer) => {
  const start = Buffer.alloc(12);
  start.write(name, "latin1");
  start.writeUInt32BE(12 + head.length, 4);
  start.writeUInt32BE(12 + head.length + body.length, 8);
  return Buffer.concat([start, head, body]);
};
/** An analysis file like rekordbox's: the path tag, then a beat grid. */
const analysis = (name: string, grid = Buffer.from([1, 2, 3, 4, 5])) => {
  const text = Buffer.from(`?/${name}\0`, "utf16le").swap16();
  const length = Buffer.alloc(4);
  length.writeUInt32BE(text.length);
  const tags = Buffer.concat([tag("PPTH", length, text), tag("PQTZ", Buffer.alloc(0), grid)]);
  const file = tag("PMAI", Buffer.alloc(16), tags);
  return file;
};

let dir: string;
let db: sqlite3.Database;
let wav: string;
const all = <T>(sql: string) =>
  new Promise<T[]>((res, rej) => db.all(sql, (e, r) => (e ? rej(e) : res(r as T[]))));
const file = (p: string) => path.join(dir, "share", p);
const slashes = (p: string) => p.replaceAll("\\", "/");

beforeEach(async () => {
  rekordbox.running = false;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wav-to-flac-"));
  wav = slashes(path.join(dir, "Ünder 'it'.wav"));
  db = new sqlite3.Database(":memory:");
  await new Promise<void>((res, rej) => db.exec(SCHEMA, (e) => (e ? rej(e) : res())));
  await all(
    `INSERT INTO djmdContent (ID, FolderPath, FileNameL, Title, ArtistID, BitRate, BitDepth, Commnt, FileType, AnalysisDataPath, rb_local_usn)
     VALUES ('song', '${wav.replaceAll("'", "''")}', 'x', 'Title', 'ar', 3072, 32, '', 11, '${DAT}', 5)`
  );
  fs.mkdirSync(path.dirname(file(DAT)), { recursive: true });
  fs.writeFileSync(file(DAT), analysis("Ünder 'it'.wav"));
  fs.writeFileSync(file(EX3), Buffer.from("another format"));
  for (const p of [DAT, EX3])
    await all(
      `INSERT INTO contentFile (ID, ContentID, Path, Hash) VALUES ('${p}', 'song', '${p}', 'old')`
    );
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await new Promise<void>((res) => db.close(() => res()));
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("renameInAnalysis", () => {
  it("changes only the file name, the grid stays", () => {
    expect(renameInAnalysis(analysis("a.wav"), "a.wav", "a.flac")).toEqual(analysis("a.flac"));
  });
  it("takes a file that has the new name already: a switch cut off by a power cut", () => {
    expect(renameInAnalysis(analysis("a.flac"), "a.wav", "a.flac")).toEqual(analysis("a.flac"));
  });
  it("refuses another song's file", () => {
    expect(() => renameInAnalysis(analysis("b.wav"), "a.wav", "a.flac")).toThrow("another song");
  });
});

describe("switchToFlac", () => {
  const flacPath = () => wav.replace(/wav$/, "flac");
  const switchIt = async () => {
    fs.writeFileSync(flacPath(), "flac!");
    const [song] = await readWavSongs(db);
    await switchToFlac(
      db,
      song,
      { path: flacPath(), bitDepth: 24, energy: 7 },
      path.join(dir, "share"),
      path.join(dir, "backup")
    );
  };

  it("points the same entry at the FLAC, with its grid and cues", async () => {
    const before = fs.readFileSync(file(DAT));
    await switchIt();
    const [row] = await all<Record<string, unknown>>(
      "SELECT *, CAST(rb_file_id AS TEXT) AS fid, typeof(rb_file_id) AS kind FROM djmdContent"
    );
    expect(row).toMatchObject({
      ID: "song",
      FolderPath: flacPath(),
      FileNameL: "Ünder 'it'.flac",
      FileType: 5,
      BitRate: 0,
      BitDepth: 24,
      FileSize: 5,
      Commnt: "7",
      kind: "text",
      fid: String(fs.statSync(flacPath(), { bigint: true }).ino),
      rb_local_usn: 1001
    });
    const now = fs.readFileSync(file(DAT));
    expect(now).toEqual(analysis("Ünder 'it'.flac"));
    expect(
      await all("SELECT Path, Hash, Size, rb_local_usn FROM contentFile ORDER BY Path")
    ).toEqual(
      [
        { Path: EX3, Hash: "old", Size: null, rb_local_usn: null },
        {
          Path: DAT,
          Hash: createHash("md5").update(now).digest("hex"),
          Size: now.length,
          rb_local_usn: 1002
        }
      ].sort((a, b) => (a.Path < b.Path ? -1 : 1))
    );
    expect(await all("SELECT int_1 FROM agentRegistry")).toEqual([{ int_1: 1002 }]);
    expect(await all("SELECT ContentID, InMsec FROM djmdCue")).toEqual([
      { ContentID: "song", InMsec: 1234 }
    ]);
    expect(fs.readFileSync(path.join(dir, "backup", "share", DAT))).toEqual(before);
  });

  it("a failure leaves the entry and the analysis files as they were", async () => {
    await all(
      "CREATE TRIGGER stop BEFORE UPDATE ON agentRegistry BEGIN SELECT RAISE(ABORT, 'full'); END"
    );
    await expect(switchIt()).rejects.toThrow("full");
    expect(fs.readFileSync(file(DAT))).toEqual(analysis("Ünder 'it'.wav"));
    expect(await all("SELECT FolderPath, rb_local_usn FROM djmdContent")).toEqual([
      { FolderPath: wav, rb_local_usn: 5 }
    ]);
  });

  it("a disk that fills up in the middle of a beat grid file does not cut it off", async () => {
    const real = fs.promises.writeFile;
    vi.spyOn(fs.promises, "writeFile").mockImplementation(async (to, data, options) => {
      if (!String(to).startsWith(path.join(dir, "share"))) return real(to, data, options);
      await real(to, (data as Buffer).subarray(0, 10));
      throw new Error("ENOSPC: no space left on device");
    });
    await expect(switchIt()).rejects.toThrow("ENOSPC");
    expect(fs.readFileSync(file(DAT))).toEqual(analysis("Ünder 'it'.wav"));
    expect(fs.readdirSync(path.dirname(file(DAT))).sort()).toEqual([
      "ANLZ0000.3EX",
      "ANLZ0000.DAT"
    ]);
    expect(await all("SELECT FolderPath FROM djmdContent")).toEqual([{ FolderPath: wav }]);
  });

  it("refuses a FLAC that is a song of its own", async () => {
    await all(
      `INSERT INTO djmdContent (ID, FolderPath) VALUES ('other', '${flacPath().replaceAll("'", "''")}')`
    );
    await expect(switchIt()).rejects.toThrow("song of its own");
  });
});

it("addFlacTag refuses what is not a FLAC", () => {
  expect(() => addFlacTag(Buffer.from("RIFFxxxxxxxx"), "COMMENT", "7")).toThrow("Not a FLAC");
});

it("lists the WAVs that are there; a drive that answers slowly holds nothing up", async () => {
  fs.writeFileSync(wav, "");
  await all("INSERT INTO djmdContent (ID, FolderPath) VALUES ('away', '//nas/music/away.wav')");
  vi.spyOn(fs, "existsSync").mockImplementation(() => {
    throw new Error("holds up the lights");
  });
  vi.spyOn(fs.promises, "access").mockImplementation(async (p) => {
    if (String(p).startsWith("//nas")) throw new Error("ENOENT");
  });
  const service = new WavToFlacService({
    withOwnConnection: (fn: (d: sqlite3.Database) => unknown) => fn(db)
  } as never);
  expect((await service.list()).map((s) => s.id)).toEqual(["song"]);
});

it.runIf(process.platform === "win32")("says which tool is a cut-off download", async () => {
  fs.writeFileSync(path.join(dir, "ffprobe.exe"), "MZ");
  vi.stubEnv("PATH", dir);
  await expect(convertToFlac(wav, `${wav}.part`)).rejects.toThrow(/ffprobe\.exe is damaged/);
});

const ffmpeg = findTool("ffmpeg");
describe.skipIf(!ffmpeg || !findTool("ffprobe"))("with ffmpeg", () => {
  const makeWav = (codec: string, ...tags: string[]) =>
    execFileSync(ffmpeg!, [
      ...["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=0.5:r=44100:a=0.8:seed=3"],
      ...["-ac", "2", "-c:a", codec, ...tags.flatMap((t) => ["-metadata", t]), wav]
    ]);
  const service = () =>
    new WavToFlacService({
      databasePath: path.join(dir, "master.db"),
      withOwnConnection: (fn: (d: sqlite3.Database) => unknown) => fn(db)
    } as never);
  const flac = () => wav.replace(/wav$/, "flac");

  it.each([
    ["pcm_s16le", 16],
    ["pcm_s24le", 24],
    ["pcm_f32le", 24]
  ])("converts %s without loss at %i bits, tags included", async (codec, bitDepth) => {
    makeWav(codec, "comment=Energy 8");
    const out = path.join(dir, "out.flac");
    expect(await convertToFlac(wav, out, { title: "Ő", artist: null })).toEqual({
      bitDepth,
      energy: 8,
      loweredDb: 0
    });
    const head = fs.readFileSync(out).toString("utf8", 0, 4000);
    expect(head).toContain("COMMENT=8");
    expect(head).toMatch(/title=Ő/i);
  });

  it.each(["pcm_f32le", "pcm_f64le"])(
    "turns a %s WAV over full scale down, uncut",
    async (codec) => {
      execFileSync(ffmpeg!, [
        ...["-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc=2*sin(2*PI*441*t):s=44100:d=12"],
        ...["-c:a", codec, wav]
      ]);
      const out = path.join(dir, "out.flac");
      const { loweredDb } = await convertToFlac(wav, out);
      expect(loweredDb).toBeCloseTo(6.03, 5); // 2 is 6.02 dB over
      const raw = execFileSync(ffmpeg!, ["-v", "error", "-i", out, "-f", "f32le", "-"], {
        maxBuffer: 1 << 26
      });
      const gain = 10 ** (-loweredDb / 20);
      let off = 0;
      for (let i = 0; i < raw.length / 4; i++)
        off = Math.max(
          off,
          Math.abs(raw.readFloatLE(i * 4) - 2 * gain * Math.sin((2 * Math.PI * 441 * i) / 44100))
        );
      expect(off).toBeLessThan(1e-6);
    }
  );

  it("converts a silent float WAV", async () => {
    execFileSync(ffmpeg!, [
      ...["-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=d=0.5"],
      ...["-c:a", "pcm_f32le", wav]
    ]);
    expect((await convertToFlac(wav, path.join(dir, "out.flac"))).loweredDb).toBe(0);
  });

  it("converts a song of the collection and switches its entry; the WAV stays", async () => {
    makeWav("pcm_s16le");
    expect(await service().convert([wav.replaceAll("/", "\\")])).toEqual([
      { path: wav, error: null, energy: null, loweredDb: 0, inRekordbox: true }
    ]);
    expect(await all("SELECT FolderPath, BitDepth, Commnt FROM djmdContent")).toEqual([
      { FolderPath: flac(), BitDepth: 16, Commnt: "" }
    ]);
    expect(fs.existsSync(wav)).toBe(true);
    expect(fs.existsSync(`${flac()}.part`)).toBe(false);
  });

  it("with rekordbox open, leaves its songs alone but converts others", async () => {
    makeWav("pcm_s16le");
    const other = wav.replace("Ünder", "Other");
    fs.copyFileSync(wav, other);
    rekordbox.running = true;
    const results = await service().convert([wav, other]);
    expect(results.map((r) => [r.error, r.inRekordbox])).toEqual([
      ["Close rekordbox first", false],
      [null, false]
    ]);
    expect(fs.existsSync(flac())).toBe(false);
    expect(fs.existsSync(other.replace(/wav$/, "flac"))).toBe(true);
  });

  it("quitting stops a long song's conversion at once and leaves nothing behind", async () => {
    execFileSync(ffmpeg!, [
      ...["-v", "error", "-y", "-f", "lavfi", "-i", "sine=d=900:r=44100"],
      ...["-ac", "2", "-c:a", "pcm_s16le", wav]
    ]);
    const wavToFlac = service();
    const converting = wavToFlac.convert([wav]);
    await expect.poll(() => fs.existsSync(`${flac()}.part`), { interval: 5 }).toBe(true);
    await wavToFlac.onModuleDestroy();
    expect((await converting)[0]).toMatchObject({ inRekordbox: false, error: expect.any(String) });
    expect(fs.existsSync(`${flac()}.part`)).toBe(false);
    expect(fs.existsSync(flac())).toBe(false);
    expect(fs.existsSync(wav)).toBe(true);
  });

  it("a FLAC that turns up while its song is converted is kept", async () => {
    execFileSync(ffmpeg!, [
      ...["-v", "error", "-y", "-f", "lavfi", "-i", "sine=d=120:r=44100"],
      ...["-ac", "2", "-c:a", "pcm_s16le", wav]
    ]);
    const converting = service().convert([wav]);
    await expect.poll(() => fs.existsSync(`${flac()}.part`), { interval: 5 }).toBe(true);
    fs.writeFileSync(flac(), "mine");
    expect((await converting)[0].error).toContain("already there");
    expect(fs.readFileSync(flac(), "utf8")).toBe("mine");
    expect(await all("SELECT FolderPath FROM djmdContent")).toEqual([{ FolderPath: wav }]);
  });

  it("the FLAC is safely on the disk before rekordbox points at it", async () => {
    makeWav("pcm_s16le");
    const pointedAtWhenSaved: unknown[] = [];
    const real = fs.promises.open;
    vi.spyOn(fs.promises, "open").mockImplementation(async (...args) => {
      const handle = await real(...args);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        await sync();
        if (args[0] === flac())
          pointedAtWhenSaved.push(...(await all("SELECT FolderPath FROM djmdContent")));
      };
      return handle;
    });
    expect((await service().convert([wav]))[0].error).toBeNull();
    expect(pointedAtWhenSaved).toEqual([{ FolderPath: wav }]);
  });

  it("refuses a WAV that is in rekordbox twice: one entry would stay on the WAV", async () => {
    makeWav("pcm_s16le");
    await all(
      `INSERT INTO djmdContent (ID, FolderPath) VALUES ('twin', '${wav.toUpperCase().replaceAll("'", "''")}')`
    );
    expect((await service().convert([wav]))[0].error).toContain("in rekordbox twice");
    expect(fs.existsSync(flac())).toBe(false);
  });

  it("a failed switch leaves no FLAC behind, an old FLAC is never replaced", async () => {
    makeWav("pcm_s16le");
    fs.rmSync(file(DAT));
    expect((await service().convert([wav]))[0].error).toContain("ENOENT");
    expect(fs.existsSync(flac())).toBe(false);
    fs.writeFileSync(flac(), "mine");
    expect((await service().convert([wav]))[0].error).toContain("already there");
    expect(fs.readFileSync(flac(), "utf8")).toBe("mine");
  });
});
