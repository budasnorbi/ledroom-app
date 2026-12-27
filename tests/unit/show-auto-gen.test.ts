import { setSavedFolders } from "@backend/nest/features/app-config/folders";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import {
  isHandled,
  MAX_TRIES,
  ShowAutoGenService,
  songsToGenerate
} from "@backend/nest/features/led/show-auto-gen.service";
import { setPlugin } from "@backend/nest/features/plugins/plugins";
import { EventEmitter } from "events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("child_process", async (original) => ({ ...(await original<object>()), spawn }));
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

  it("takes the songs guests asked for first, in their order, also handled ones", () => {
    const asked = ["z", "b"];
    const songs = songsToGenerate(["a", "b", "z"], new Set(["z"]), {}, new Map(), 5000, 0, asked);
    expect(songs).toEqual(["z", "b", "a"]);
  });

  describe("songs guests ask for", () => {
    const timelineWith = (known?: string[]) => {
      const timeline = new InMemoryTimelineRepository();
      if (known) timeline.saveAppData("autoShowKnown", known);
      return timeline;
    };
    /** The service with a generator that only notes the songs, and its tick. */
    const start = (timeline: InMemoryTimelineRepository, analysed: string[]) => {
      const service = new ShowAutoGenService(
        { getAnalysedIds: async () => analysed } as never,
        timeline
      );
      const inner = service as unknown as {
        tick(): Promise<void>;
        generate(id: string): Promise<void>;
      };
      const made: string[] = [];
      inner.generate = async (id) => void made.push(id);
      return { service, made, tick: () => inner.tick() };
    };
    const mine = { label: "mine", startMs: 0, endMs: 1000, effect: { ...DEFAULT_WLED_EFFECT } };
    beforeEach(() => {
      vi.stubEnv("SHOW_GEN_PYTHON", "python");
      return () => vi.unstubAllEnvs();
    });

    it("makes one for a library song without a show, not for one that has it", async () => {
      const timeline = timelineWith(["old", "done", "other"]);
      timeline.upsertRegion({ ...mine, songId: "done" });
      const { service, made, tick } = start(timeline, ["old", "done", "other"]);
      service.ask("done");
      await tick();
      expect(made).toEqual([]);
      service.ask("old");
      await tick();
      expect(made).toEqual(["old"]);
    });

    it("remembers them over the plugin being off", async () => {
      const timeline = timelineWith(["a", "b"]);
      const { service, made, tick } = start(timeline, ["a", "b"]);
      service.ask("b");
      timeline.saveAppData("plugins", { "show-generator": false });
      await tick();
      timeline.saveAppData("plugins", { "show-generator": true });
      await tick();
      expect(made).toEqual(["b"]);
    });

    it("forgets one that got a show or was taken off the list", async () => {
      const timeline = timelineWith(["a", "b"]);
      const { service, made, tick } = start(timeline, ["a", "b"]);
      service.ask("a");
      service.ask("b");
      timeline.upsertRegion({ ...mine, songId: "a" });
      service.forget("b");
      await tick();
      timeline.clearSong("a");
      await tick();
      expect(made).toEqual([]);
    });

    it("leaves a new song empty when the DJ clears the show they made for it", async () => {
      vi.useFakeTimers();
      try {
        const timeline = timelineWith(["old"]);
        const { made, tick } = start(timeline, ["old", "new"]);
        timeline.upsertRegion({ ...mine, songId: "new" });
        await tick();
        timeline.clearSong("new");
        await tick();
        vi.advanceTimersByTime(10 * 60_000);
        await tick();
        expect(made).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("tries a song given up on again, with all its tries", () => {
      const timeline = timelineWith(["a"]);
      timeline.saveAppData("autoShowRuns", { a: { ok: false, tries: 3 }, b: { ok: true } });
      start(timeline, ["a"]).service.ask("a");
      expect(timeline.getAppData("autoShowRuns")).toEqual({ b: { ok: true } });
    });
  });

  describe("the generator's process", () => {
    beforeEach(() => {
      vi.stubEnv("SHOW_GEN_PYTHON", "python");
      vi.useFakeTimers();
      spawn.mockReset().mockImplementation(() => new EventEmitter());
      return () => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
      };
    });
    const start = (getAnalysedIds: () => Promise<string[]>) => {
      const timeline = new InMemoryTimelineRepository();
      timeline.saveAppData("autoShowKnown", []);
      const service = new ShowAutoGenService({ getAnalysedIds } as never, timeline);
      return { timeline, service };
    };

    it("a failed run that cannot be saved (disk full) waits for its next try too", async () => {
      const { timeline, service } = start(async () => ["new"]);
      service.onModuleInit();
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(spawn).toHaveBeenCalledTimes(1);
      const save = vi.spyOn(timeline, "saveAppData").mockImplementation(() => {
        throw new Error("database or disk is full");
      });
      const child = spawn.mock.results[0].value as EventEmitter;
      expect(() => child.emit("exit", 1)).not.toThrow();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(spawn).toHaveBeenCalledTimes(1);
      save.mockRestore();
      await vi.advanceTimersByTimeAsync(25 * 60_000);
      expect(spawn).toHaveBeenCalledTimes(2);
      service.onModuleDestroy();
    });

    it("analyses a song when asked, one at a time, and keeps why it failed", async () => {
      const { service, timeline } = start(async () => ["new"]);
      setPlugin(timeline, "show-generator", false); // no shows, but the analysis was asked for
      service.onModuleInit();
      await service.analyse("a");
      expect(spawn.mock.calls[0][1].slice(1)).toEqual(["a", "--analyse"]);
      await vi.advanceTimersByTimeAsync(3 * 60_000);
      await service.analyse("a"); // pressed twice
      await expect(service.analyse("b")).rejects.toThrow("Another song");
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(service.analysisState("a")).toMatchObject({ running: true, error: null });
      const child = spawn.mock.results[0].value as EventEmitter;
      child.emit("error", new Error("no Python"));
      expect(service.analysisState("a")).toMatchObject({ running: false, error: "no Python" });
      await service.analyse("a");
      expect(service.analysisState("a")).toMatchObject({ running: true, error: null });
      service.onModuleDestroy();
    });

    it("says why an analysis failed, not how the programs it runs end their output", async () => {
      const { service } = start(async () => []);
      const fail = async (...printed: string[]) => {
        await service.analyse("a");
        const child = spawn.mock.results.at(-1)!.value as EventEmitter & { stderr: EventEmitter };
        for (const text of printed) child.stderr.emit("data", Buffer.from(text));
        child.emit("exit", 1);
        return service.analysisState("a").error;
      };
      spawn.mockImplementation(() =>
        Object.assign(new EventEmitter(), { stderr: new EventEmitter() })
      );
      const node = (message: string) =>
        `C:\\x.cjs:1\n  throw new Error();\n  ^\n\nError: ${message}\n    at load (C:\\x.cjs:1:24)\n` +
        `${"    at Module._compile (node:internal/modules/cjs/loader:1929:14)\n".repeat(30)}\nNode.js v24.22.3\n`;
      const failed = node("Command failed: python.exe deep_analyse.py");
      const noPhrases = `"Song" has no phrases: analyse it in rekordbox with Phrase on`;
      expect(await fail(node(noPhrases), failed)).toBe(`Error: ${noPhrases}`);
      const python = "Traceback (most recent call last):\r\n  File x\r\n";
      const full = "torch.cuda.OutOfMemoryError: CUDA out of memory.";
      expect(await fail(`${python}${full}\r\n`, failed)).toBe(full);
      expect(await fail(failed)).toMatch(/^Error: Command failed/); // Python itself crashed
    });

    it("starts none when LEDroom quits while the songs are read", async () => {
      let answer = (_: string[]) => {};
      const read = vi.fn(async () => ["new"]);
      const { service } = start(read);
      const { tick } = service as unknown as { tick(): Promise<void> };
      await tick.call(service); // seen, not settled yet
      vi.advanceTimersByTime(5 * 60_000);
      read.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      void tick.call(service);
      service.onModuleDestroy();
      answer(["new"]);
      await vi.advanceTimersByTimeAsync(0);
      expect(spawn).not.toHaveBeenCalled();
    });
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
