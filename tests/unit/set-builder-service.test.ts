import type {
  CueRow,
  HotCueTimeRow,
  LibraryRow,
  PlaylistMemberRow,
  RekordboxRepository
} from "@backend/nest/features/rekordbox-db/rekordbox-db.repository";
import { RekordboxDBService } from "@backend/nest/features/rekordbox-db/rekordbox-db.service";
import type { DjmdContent } from "@backend/nest/features/rekordbox-db/table.types";
import type { RecommendOptions } from "@backend/nest/features/set-builder/set-builder.schemas";
import { SetBuilderService } from "@backend/nest/features/set-builder/set-builder.service";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, describe, expect, it, vi } from "vitest";

const row = (ID: string, p: Partial<LibraryRow> = {}): LibraryRow => ({
  ID,
  Title: `Track ${ID}`,
  Artist: "Artist",
  Genre: "House",
  BPM: 12800,
  KeyName: "8A",
  Commnt: "7",
  Label: null,
  Length: 300,
  Rating: 0,
  FolderPath: `D:\\Music\\${ID}.wav`,
  ImagePath: null,
  ...p
});

/** A repository answering from fixed rows (only what the services read). */
function fakeRepo(data: {
  rows?: LibraryRow[];
  members?: PlaylistMemberRow[];
  cues?: CueRow[];
  allCues?: HotCueTimeRow[];
  song?: Partial<DjmdContent> | null;
}) {
  return {
    getLibraryRows: vi.fn(async () => data.rows ?? []),
    getPlaylistMembers: vi.fn(async () => data.members ?? []),
    getCueRows: vi.fn(async () => data.cues ?? []),
    getAllHotCueRows: vi.fn(async () => data.allCues ?? []),
    getSong: vi.fn(async () => (data.song === undefined ? null : data.song))
  } as unknown as RekordboxRepository & {
    getLibraryRows: ReturnType<typeof vi.fn>;
    getPlaylistMembers: ReturnType<typeof vi.fn>;
  };
}

const opts = (p: Partial<RecommendOptions> = {}): RecommendOptions => ({
  lastId: null,
  criteria: { bpm: true, key: true, energy: true },
  nextId: null,
  bpmTolerancePct: 4,
  scenario: "normal",
  phases: [],
  targetEnergy: null,
  rampTargetBpm: null,
  rampStepBpm: 2,
  excludeIds: [],
  limit: 50,
  ...p
});

describe("SetBuilderService (the collection as the set builder sees it)", () => {
  it("resolves BPM, Camelot key, MIK energy, phases and app URLs", async () => {
    const repo = fakeRepo({
      rows: [
        row("1", { BPM: 12850, KeyName: "Am", Commnt: "8", ImagePath: "/PIONEER/art/1.jpg" }),
        row("2", { KeyName: null, Commnt: "https://youtu.be/x", BPM: null }),
        row("3", { Commnt: null, Label: "Energy 5" })
      ],
      members: [
        { Name: "hard", ContentID: "1" },
        { Name: "Warmup", ContentID: "1" },
        { Name: "Warmup", ContentID: "1" } // twice in a playlist: one phase
      ]
    });
    const service = new SetBuilderService(new RekordboxDBService(repo));
    const [a, b, c] = await service.getLibrary();
    expect(c.energy).toBe(5); // no energy in the comment: taken from the label tag

    expect(a).toMatchObject({
      id: "1",
      bpm: 128.5,
      key: "Am",
      camelot: "8A",
      energy: 8,
      phases: ["warmup", "hard"], // flow order, names matched ignoring case
      filePath: "D:\\Music\\1.wav",
      url: "audio:///D%3A/Music/1.wav" // each path part encoded, as for the LED player
    });
    expect(a.imageUrl).toMatch(/^image:\/\/\/.*PIONEER\/art\/1\.jpg$/);
    expect(b).toMatchObject({ bpm: null, camelot: null, energy: null, phases: [], imageUrl: null });
    expect(repo.getPlaylistMembers).toHaveBeenCalledWith(["Warmup", "Building", "Peak", "Hard"]);
  });

  it("gives each track its mix points from the hot cues: B to the last one", async () => {
    const repo = fakeRepo({
      rows: [row("1", { Length: 300 }), row("2", { Length: 200 })],
      allCues: [
        { ContentID: "1", Kind: 1, InMsec: 0 },
        { ContentID: "1", Kind: 2, InMsec: 45_000 },
        { ContentID: "1", Kind: 6, InMsec: 255_500 }
      ]
    });
    const service = new SetBuilderService(new RekordboxDBService(repo));
    const [a, b] = await service.getLibrary();
    expect(a.mix).toEqual({ mixInS: 45, mixOutS: 255.5 });
    expect(b.mix).toEqual({ mixInS: 0, mixOutS: 200 }); // no cues: the whole track
  });

  it("reads the database once until refreshed", async () => {
    const repo = fakeRepo({ rows: [row("1")] });
    const service = new SetBuilderService(new RekordboxDBService(repo));
    await service.getLibrary();
    await service.getLibrary();
    expect(repo.getLibraryRows).toHaveBeenCalledTimes(1);
    await service.refresh();
    expect(repo.getLibraryRows).toHaveBeenCalledTimes(2);
  });

  it("tries again after a failed read", async () => {
    const repo = fakeRepo({ rows: [row("1")] });
    repo.getLibraryRows.mockRejectedValueOnce(new Error("database locked"));
    const service = new SetBuilderService(new RekordboxDBService(repo));
    await expect(service.getLibrary()).rejects.toThrow("could not be read");
    await expect(service.getLibrary()).resolves.toHaveLength(1);
  });

  it("recommends after the track named by lastId", async () => {
    const repo = fakeRepo({
      rows: [row("last"), row("match"), row("clash", { KeyName: "2B" })]
    });
    const service = new SetBuilderService(new RekordboxDBService(repo));
    const recs = await service.recommend(opts({ lastId: "last" }));
    expect(recs.map((r) => r.track.id)).toEqual(["match"]);
    expect(await service.recommend(opts({ lastId: "unknown" }))).toEqual([]);
  });

  it("leaves out and scores against the track named by nextId", async () => {
    const repo = fakeRepo({ rows: [row("last"), row("match"), row("next")] });
    const service = new SetBuilderService(new RekordboxDBService(repo));
    const recs = await service.recommend(opts({ lastId: "last", nextId: "next" }));
    expect(recs.map((r) => r.track.id)).toEqual(["match"]);
    expect(recs[0].reasons.some((r) => r.kind === "next")).toBe(true);
  });
});

describe("RekordboxDBService.getHotCues", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-cues-test-"));
  afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const song = (FolderPath: string, p: Partial<DjmdContent> = {}): Partial<DjmdContent> => ({
    ID: "1",
    FolderPath,
    FileType: null,
    SampleRate: 44100,
    ...p
  });

  it("maps rekordbox's cue kinds to A-H (Kind 4 skipped), first of a slot wins", async () => {
    const repo = fakeRepo({
      song: song("D:\\Music\\1.wav"),
      cues: [
        { Kind: 1, InMsec: 100, Comment: null },
        { Kind: 2, InMsec: 32000, Comment: "Intro" },
        { Kind: 2, InMsec: 99000, Comment: null },
        { Kind: 5, InMsec: 64000, Comment: "" },
        { Kind: 9, InMsec: 200000, Comment: null },
        { Kind: 10, InMsec: 1, Comment: null }
      ]
    });
    const cues = await new RekordboxDBService(repo).getHotCues("1");
    expect(cues).toEqual([
      { slot: 0, label: "A", timeS: 0.1, comment: null },
      { slot: 1, label: "B", timeS: 32, comment: "Intro" },
      { slot: 3, label: "D", timeS: 64, comment: null },
      { slot: 7, label: "H", timeS: 200, comment: null }
    ]);
  });

  it("moves MP3 cues by the encoder delay, as the beat grid", async () => {
    // an MPEG-1 Layer III stereo frame with an Info tag: 1152 + 576 samples at 48 kHz = 36 ms
    const file = path.join(tmpDir, "track.mp3");
    const bytes = Buffer.alloc(256);
    bytes.set([0xff, 0xfb, 0x90, 0x00], 0);
    bytes.write("Info", 36, "ascii");
    fs.writeFileSync(file, bytes);
    const repo = fakeRepo({
      song: song(file, { SampleRate: 48000 }),
      cues: [{ Kind: 2, InMsec: 1036, Comment: null }]
    });
    const [cue] = await new RekordboxDBService(repo).getHotCues("1");
    expect(cue.timeS).toBeCloseTo(1);
  });

  it("keeps rekordbox's time when the file can't be read", async () => {
    const repo = fakeRepo({
      song: song(path.join(tmpDir, "missing.mp3")),
      cues: [{ Kind: 1, InMsec: 5000, Comment: null }]
    });
    const [cue] = await new RekordboxDBService(repo).getHotCues("1");
    expect(cue.timeS).toBe(5);
  });

  it("is NOT_FOUND for an unknown track", async () => {
    const repo = fakeRepo({ song: null });
    await expect(new RekordboxDBService(repo).getHotCues("x")).rejects.toMatchObject({
      code: "NOT_FOUND"
    });
  });
});
