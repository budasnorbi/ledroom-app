import { expect, it, vi } from "vitest";

const execFileSync = vi.hoisted(() => vi.fn());
vi.mock("child_process", async (original) => ({ ...(await original<object>()), execFileSync }));
vi.mock("../../src/backend/nest/features/led/timeline.sqlite", () => ({
  SqliteTimelineRepository: { tryOpen: () => null }
}));
vi.mock("../../src/backend/nest/features/rekordbox-db/rekordbox-db.repository", () => ({
  RekordboxRepository: class {
    withOwnConnection = async () => [];
  }
}));
vi.mock("../../src/backend/nest/features/rekordbox-db/rekordbox-db.service", () => ({
  RekordboxDBService: class {
    getSongDetails = async () => ({
      Title: "Nothing",
      FolderPath: "D:/nothing.wav",
      encoderDelayMs: 0,
      phrases: { phrases: [{}] },
      beatGrid: { bpm: 120, beats: [{ offsetMs: 0, beatWithinBar: 1 }] }
    });
  }
}));

it("analyse.ts says that a song is silent, in the form LEDroom shows as the reason", async () => {
  execFileSync.mockReturnValue(Buffer.alloc(8 * 22050));
  const argv = process.argv;
  const print = vi.spyOn(console, "error").mockImplementation(() => {});
  const exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
  process.argv = [argv[0], "analyse", "7", "no-folder/song.json", "no.db"];
  try {
    await import("../../tools/show-gen/analyse"); // it runs when loaded
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(print).toHaveBeenCalledWith(`Error: "Nothing" is silent: nothing to make a show from`);
  } finally {
    process.argv = argv;
    print.mockRestore();
    exit.mockRestore();
  }
});
