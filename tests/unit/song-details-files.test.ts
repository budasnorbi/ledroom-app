import type { RekordboxRepository } from "@backend/nest/features/rekordbox-db/rekordbox-db.repository";
import { RekordboxDBService } from "@backend/nest/features/rekordbox-db/rekordbox-db.service";
import * as folders from "@backend/nest/features/app-config/folders";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tag = (fourcc: string, header: number, body: Buffer) => {
  const head = Buffer.alloc(header);
  head.write(fourcc, 0, "ascii");
  head.writeUInt32BE(header, 4);
  head.writeUInt32BE(header + body.length, 8);
  return Buffer.concat([head, body]);
};

/** A 128 BPM grid of 8 beats (.DAT). */
function dat(): Buffer {
  const beats = Buffer.alloc(8 * 8);
  for (let i = 0; i < 8; i++) {
    beats.writeUInt16BE((i % 4) + 1, i * 8);
    beats.writeUInt16BE(12800, i * 8 + 2);
    beats.writeUInt32BE(Math.round(50 + i * 468.75), i * 8 + 4);
  }
  const grid = tag("PQTZ", 24, beats);
  grid.writeUInt32BE(8, 20);
  return Buffer.concat([tag("PMAI", 28, Buffer.alloc(0)), grid]);
}

/** One phrase, the whole song (.EXT). */
function ext(): Buffer {
  const phrase = Buffer.alloc(24);
  phrase.writeUInt16BE(1, 0);
  phrase.writeUInt16BE(1, 2);
  phrase.writeUInt16BE(3, 4);
  const song = tag("PSSI", 32, phrase);
  song.writeUInt32BE(24, 12);
  song.writeUInt16BE(1, 16);
  song.writeUInt16BE(1, 18);
  song.writeUInt16BE(9, 26);
  return Buffer.concat([tag("PMAI", 28, Buffer.alloc(0)), song]);
}

describe("getSongDetails reads the song's files", () => {
  let dir: string;
  let song: { FolderPath: string; AnalysisDataPath: string; FileType: number; SampleRate: number };
  const details = () =>
    new RekordboxDBService({
      getSong: async () => song
    } as unknown as RekordboxRepository).getSongDetails("1");

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-song-files-"));
    vi.spyOn(folders, "savedFolders").mockReturnValue({ rekordboxDir: dir });
    fs.mkdirSync(path.join(dir, "share"));
    fs.writeFileSync(path.join(dir, "share", "ANLZ0000.DAT"), dat());
    song = {
      FolderPath: path.join(dir, "a.wav"),
      AnalysisDataPath: "ANLZ0000.DAT",
      FileType: 11,
      SampleRate: 44100
    };
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("a cut-off .EXT costs the phrases, never the beat grid", async () => {
    const whole = ext();
    const file = path.join(dir, "share", "ANLZ0000.EXT");
    fs.writeFileSync(file, whole);
    expect((await details()).phrases?.phrases).toHaveLength(1);
    for (let length = 0; length < whole.length; length++) {
      fs.writeFileSync(file, whole.subarray(0, length));
      const { beatGrid, phrases } = await details();
      expect([length, beatGrid.totalBeats, phrases]).toEqual([length, 8, null]);
    }
  });

  it("finds the info frame of an MP3 behind two ID3 tags, like the player's decoder does", async () => {
    const id3 = Buffer.alloc(57);
    id3.write("ID3", 0, "ascii");
    id3[3] = 3;
    id3[9] = 47;
    const frame = Buffer.alloc(417);
    frame.set([0xff, 0xfb, 0x90, 0]);
    frame.write("Info", 36, "ascii");
    song = { ...song, FolderPath: path.join(dir, "a.mp3"), FileType: 1 };
    for (const tags of [0, 1, 2, 3]) {
      fs.writeFileSync(song.FolderPath, Buffer.concat([...Array(tags).fill(id3), frame]));
      expect((await details()).encoderDelayMs).toBeCloseTo((1728 / 44100) * 1000);
    }
  });
});
