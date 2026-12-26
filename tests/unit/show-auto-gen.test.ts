import { setSavedFolders } from "@backend/nest/features/app-config/folders";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import {
  isHandled,
  MAX_TRIES,
  ShowAutoGenService,
  songsToGenerate
} from "@backend/nest/features/led/show-auto-gen.service";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }));

describe("songsToGenerate (background shows for new tracks)", () => {
  it("takes new analysed tracks without a show, once rekordbox had time to finish", () => {
    const firstSeen = new Map<string, number>();
    const known = new Set(["old"]);
    const withRegions = { edited: 12 };
    const analysed = ["old", "edited", "new"];
    expect(songsToGenerate(analysed, known, withRegions, firstSeen, 0, 1000)).toEqual([]);
    expect(songsToGenerate(analysed, known, withRegions, firstSeen, 999, 1000)).toEqual([]);
    expect(songsToGenerate(analysed, known, withRegions, firstSeen, 1000, 1000)).toEqual(["new"]);
  });

  it("takes a song a guest asked for first", () => {
    const seen = new Map([["asked", 0]]);
    const songs = songsToGenerate(["a", "asked"], new Set(), {}, seen, 5000, 0, new Set(["asked"]));
    expect(songs).toEqual(["asked", "a"]);
  });

  it("makes a show for a library song a guest asked for, not for one that has a show", () => {
    vi.stubEnv("SHOW_GEN_PYTHON", "python");
    const timeline = new InMemoryTimelineRepository();
    timeline.saveAppData("autoShowKnown", ["old", "done", "other"]);
    timeline.upsertRegion({
      songId: "done",
      label: "mine",
      startMs: 0,
      endMs: 1000,
      effect: { ...DEFAULT_WLED_EFFECT }
    });
    const service = new ShowAutoGenService({} as never, timeline);
    service.ask("old");
    service.ask("done");
    expect(timeline.getAppData("autoShowKnown")).toEqual(["done", "other"]);
    vi.unstubAllEnvs();
  });

  it("leaves the tracks of a newly picked library alone, like those of the first one", async () => {
    const timeline = new InMemoryTimelineRepository();
    let analysed = ["a"];
    const service = new ShowAutoGenService(
      { getAnalysedIds: async () => analysed } as never,
      timeline
    );
    const tick = () => (service as unknown as { tick(): Promise<void> }).tick();
    try {
      setSavedFolders({ rekordboxDir: "D:/one" });
      await tick();
      analysed = ["b", "c"];
      setSavedFolders({ rekordboxDir: "D:/two" });
      await tick();
      expect(timeline.getAppData("autoShowKnown")).toEqual(["a", "b", "c"]);
    } finally {
      setSavedFolders({});
    }
  });

  it("gives up on a failing song only after a few tries, and waits between them", () => {
    expect(isHandled({ ok: true, tries: 1 })).toBe(true);
    expect(isHandled({ ok: false, tries: 1 })).toBe(false);
    expect(isHandled({ ok: false, tries: MAX_TRIES })).toBe(true);
    // the next try is set ahead: until then the other songs go first
    const firstSeen = new Map([["failed", 5000]]);
    expect(songsToGenerate(["failed", "b"], new Set(), {}, firstSeen, 1000, 0)).toEqual(["b"]);
    expect(songsToGenerate(["failed"], new Set(), {}, firstSeen, 5000, 0)).toEqual(["failed"]);
  });
});
