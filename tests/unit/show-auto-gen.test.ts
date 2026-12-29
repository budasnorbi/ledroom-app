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
const killTree = vi.hoisted(() => vi.fn());
vi.mock("@backend/nest/features/dependencies/kill-tree", () => ({ killTree }));
vi.mock("electron", () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => "the data folder" }
}));

/** No music: rekordbox closed, LEDroom's own player still. */
const quiet = () => [{ getDecks: () => [] }, { isPlaying: () => false }] as never as [never, never];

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
        timeline,
        ...quiet()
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
      killTree.mockReset();
      return () => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
      };
    });
    const start = (getAnalysedIds: () => Promise<string[]>, music = quiet()) => {
      const timeline = new InMemoryTimelineRepository();
      timeline.saveAppData("autoShowKnown", []);
      const service = new ShowAutoGenService({ getAnalysedIds } as never, timeline, ...music);
      return { timeline, service };
    };

    it("a failed run that cannot be saved (disk full) waits for its next try too", async () => {
      const { timeline, service } = start(async () => ["new"]);
      service.onModuleInit();
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(spawn).toHaveBeenCalledTimes(1);
      // the plain arrangement first, never over a show
      expect(spawn.mock.calls[0][1].slice(1)).toEqual([
        "new",
        "--arrangement",
        "--write",
        "--if-empty"
      ]);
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

    it("makes a guest's song its full show at once, a library song or a download", async () => {
      for (const how of ["library", "download"]) {
        spawn.mockClear();
        const { service } = start(async () => ["new"]);
        if (how === "library") service.ask("new");
        else service.requested = async (id) => id === "new";
        service.onModuleInit();
        await vi.advanceTimersByTimeAsync(4 * 60_000);
        expect(spawn.mock.calls[0][1].slice(1)).toEqual(["new", "--write", "--if-empty"]);
        service.onModuleDestroy();
      }
    });

    it("analyses a song when asked, one at a time, and keeps why it failed", async () => {
      const { service, timeline } = start(async () => ["new"]);
      setPlugin(timeline, "show-generator", false); // no shows, but the analysis was asked for
      service.onModuleInit();
      await service.analyse("a");
      expect(spawn.mock.calls[0][1].slice(1)).toEqual(["a", "--analyse"]);
      // its own guess would be the usual folder: a test's app wrote shows into the DJ's
      expect(spawn.mock.calls[0][2].env.LEDROOM_USER_DATA).toBe("the data folder");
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

    it("makes another show when asked, never two runs at once, and tells the app and the DJ", async () => {
      const { service, timeline } = start(async () => []);
      const told = vi.fn();
      service.onGenerated(told);
      const children = () =>
        spawn.mock.results.map((r) => r.value as EventEmitter & { stdout: EventEmitter });
      spawn.mockImplementation(() =>
        Object.assign(new EventEmitter(), { stdout: new EventEmitter() })
      );
      const first = service.again("a");
      expect(spawn.mock.calls[0][1].slice(1)).toEqual(["a", "--reuse", "--write", "--again"]);
      await expect(service.again("b")).rejects.toThrow("try again");
      expect(service.noShowReason("a").text).toBe("Its show is being made");
      children()[0].emit("exit", 0);
      await first;
      expect(told).toHaveBeenCalledWith("a");
      const byHand = service.again("a");
      children()[1].stdout.emit("data", Buffer.from("a: not written, the song has a show"));
      children()[1].emit("exit", 0);
      await expect(byHand).rejects.toThrow("made by hand");
      const failed = service.again("a", "marked");
      expect(spawn.mock.lastCall![1].at(-1)).toBe("--marked");
      children()[2].emit("exit", 1);
      await expect(failed).rejects.toThrow("stopped");
      expect(told).toHaveBeenCalledTimes(1);
      const arranged = service.again("a", "arranged");
      expect(spawn.mock.lastCall![1].at(-1)).toBe("--arranged");
      children()[3].emit("exit", 0);
      await arranged;
      setPlugin(timeline, "show-generator", false);
      await expect(service.again("a")).rejects.toThrow("switched off");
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

    it("tells the DJ why a song has no show", async () => {
      const { service, timeline } = start(async () => ["new", "old"]);
      timeline.saveAppData("autoShowKnown", ["old"]);
      const why = (id: string) => service.noShowReason(id);
      spawn.mockImplementation(() =>
        Object.assign(new EventEmitter(), { stderr: new EventEmitter() })
      );
      service.onModuleInit();
      expect(why("old").text).toMatch(/not new/);
      expect(why("new").text).toMatch(/once no music plays/);
      const trace = "    at Module._compile (node:internal/modules/cjs/loader:1929:14)\n".repeat(
        50
      );
      for (let i = 0; i < MAX_TRIES; i++) {
        await vi.advanceTimersByTimeAsync(35 * MINUTE);
        expect(why("new")).toEqual({ text: "Its show is being made", failed: false });
        const text = `Error opening input files: No such file or directory\n${trace}Node.js v24\n`;
        childOf(i).stderr.emit("data", Buffer.from(text));
        childOf(i).emit("exit", 1);
      }
      expect(why("new")).toEqual({
        text: "Making its show failed, given up after 3 tries: Error opening input files: No such file or directory",
        failed: true
      });
      // as an earlier version kept it
      const run = {
        ok: false,
        tries: 1,
        error: "ValueError: bad\n\nError: Command failed: x\n  at y"
      };
      timeline.saveAppData("autoShowRuns", { old: run });
      expect(why("old").text).toBe("Making its show failed, it is tried again: ValueError: bad");
      setPlugin(timeline, "show-generator", false);
      expect(why("new")).toMatchObject({ text: expect.stringMatching(/Settings/), failed: false });
      service.onModuleDestroy();
    });

    it("a run that ends without a word gives a reason too", async () => {
      const { service } = start(async () => []);
      await service.analyse("a");
      childOf(0).emit("exit", 1);
      expect(service.analysisState("a").error).toBe("it stopped without saying why");
    });

    it("counts a run Windows refused to start as a try, and says so", async () => {
      const { service, timeline } = start(async () => ["new"]);
      spawn.mockImplementation(() => {
        throw new Error("spawn UNKNOWN");
      });
      service.onModuleInit();
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      expect(spawn).toHaveBeenCalledTimes(1); // not every minute
      expect(timeline.getAppData("autoShowRuns")).toMatchObject({
        new: { ok: false, tries: 1, error: "spawn UNKNOWN" }
      });
      service.onModuleDestroy();
    });

    const MINUTE = 60_000;
    const songOf = (call: number) => spawn.mock.calls[call][1][1] as string;
    const childOf = (call: number) =>
      spawn.mock.results[call].value as EventEmitter & { stderr: EventEmitter };

    it("stops a run that hangs and goes on with the next song, also an analysis", async () => {
      const { service, timeline } = start(async () => ["hung", "next"]);
      killTree.mockImplementation((child: EventEmitter) => child.emit("exit", null));
      service.onModuleInit();
      await vi.advanceTimersByTimeAsync(4 * MINUTE);
      expect(songOf(0)).toBe("hung");
      vi.setSystemTime(Date.now() + 9 * 60 * MINUTE); // asleep for hours: the run goes on after it
      await vi.advanceTimersByTimeAsync(50 * MINUTE);
      expect(killTree).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(12 * MINUTE);
      expect(killTree).toHaveBeenCalledTimes(1);
      expect(songOf(1)).toBe("next");
      const runs = timeline.getAppData("autoShowRuns") as Record<string, object>;
      expect(runs.hung).toMatchObject({
        ok: false,
        tries: 1,
        error: expect.stringMatching(/not done after 60 minutes/)
      });
      childOf(1).emit("exit", 0);
      await service.analyse("a");
      await vi.advanceTimersByTimeAsync(61 * MINUTE);
      expect(service.analysisState("a").error).toMatch(/not done after 60 minutes/);
      service.onModuleDestroy();
    });

    it.each(["a deck", "LEDroom's player"])(
      "waits while %s plays, and a while longer",
      async (on) => {
        let plays = true;
        const deck = () => ({ playing: plays, readAt: performance.now() });
        const music = [
          { getDecks: () => [null, on === "a deck" ? deck() : null] },
          { isPlaying: () => plays && on !== "a deck" }
        ] as never as [never, never];
        const { service, timeline } = start(async () => ["new", "wish"], music);
        timeline.saveAppData("autoShowKnown", ["wish"]);
        service.ask("wish");
        service.onModuleInit();
        await vi.advanceTimersByTimeAsync(30 * MINUTE);
        expect(spawn).not.toHaveBeenCalled();
        expect(timeline.getAppData("autoShowAsked")).toEqual(["wish"]);
        await service.analyse("a"); // the DJ's own button
        expect(songOf(0)).toBe("a");
        childOf(0).emit("exit", 0);
        plays = false;
        await vi.advanceTimersByTimeAsync(3 * MINUTE); // between two songs
        plays = true;
        await vi.advanceTimersByTimeAsync(2 * MINUTE);
        plays = false;
        await vi.advanceTimersByTimeAsync(4 * MINUTE);
        expect(spawn).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(2 * MINUTE);
        expect(songOf(1)).toBe("wish");
        plays = true; // a run already going is finished
        await vi.advanceTimersByTimeAsync(5 * MINUTE);
        expect(killTree).not.toHaveBeenCalled();
        service.onModuleDestroy();
      }
    );

    it("a deck that says it plays but stands still holds nothing up", async () => {
      const music = [
        { getDecks: () => [{ playing: true, readAt: -1000 }] },
        { isPlaying: () => false }
      ] as never as [never, never];
      const { service } = start(async () => ["new"], music);
      service.onModuleInit();
      await vi.advanceTimersByTimeAsync(4 * MINUTE);
      expect(spawn).toHaveBeenCalledTimes(1);
      service.onModuleDestroy();
    });

    it("doesn't count a try while a terminal makes the same show", async () => {
      spawn.mockImplementation(() =>
        Object.assign(new EventEmitter(), { stderr: new EventEmitter() })
      );
      const { service, timeline } = start(async () => ["a"]);
      service.onModuleInit();
      await vi.advanceTimersByTimeAsync(4 * MINUTE);
      const text =
        "x.mjs:64\n    throw new Error(`Already`);\n\nError: Already running for a (process 7)";
      childOf(0).stderr.emit("data", Buffer.from(text));
      childOf(0).emit("exit", 1);
      expect(timeline.getAppData("autoShowRuns")).toBeNull();
      await vi.advanceTimersByTimeAsync(32 * MINUTE);
      expect(spawn).toHaveBeenCalledTimes(2);
      service.onModuleDestroy();
    });

    it("can analyse again after Windows refused to start one", async () => {
      const { service } = start(async () => []);
      spawn.mockImplementationOnce(() => {
        throw new Error("spawn UNKNOWN");
      });
      await expect(service.analyse("a")).rejects.toThrow("spawn UNKNOWN");
      expect(service.analysisState("a").running).toBe(false);
      await service.analyse("b");
      expect(service.analysisState("b").running).toBe(true);
    });

    it("takes a library picked while the songs of the last one are read as another one", async () => {
      const { service, timeline } = start(async () => {
        const first = !timeline.getAppData("autoShowLibrary");
        if (first) return ["old"];
        if (reads++ === 0) {
          setSavedFolders({ rekordboxDir: "D:/two" });
          return ["old"];
        }
        return ["b", "c"];
      });
      let reads = 0;
      const { tick } = service as unknown as { tick(): Promise<void> };
      try {
        setSavedFolders({ rekordboxDir: "D:/one" });
        for (let i = 0; i < 3; i++) await tick.call(service);
        expect(timeline.getAppData("autoShowKnown")).toEqual(["b", "c"]);
      } finally {
        setSavedFolders({});
      }
    });

    it("works through many new songs one at a time, past failing, deleted and edited ones", async () => {
      let songs = Array.from({ length: 30 }, (_, i) => `s${i}`);
      const { service, timeline } = start(async () => songs);
      const bad = ["s3", "s10"];
      let open = 0;
      const made: string[] = [];
      spawn.mockImplementation((_: string, [, id]: string[]) => {
        const child = new EventEmitter();
        expect(++open).toBe(1);
        made.push(id);
        setTimeout(() => {
          open--;
          child.emit("exit", bad.includes(id) ? 1 : 0);
        }, 2.5 * MINUTE);
        return child;
      });
      service.onModuleInit();
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      vi.setSystemTime(Date.now() - 5 * 60 * MINUTE); // the clock is set back
      songs = songs.filter((id) => id !== "s20");
      const mine = { label: "mine", startMs: 0, endMs: 1000, effect: { ...DEFAULT_WLED_EFFECT } };
      timeline.upsertRegion({ ...mine, songId: "s21" });
      await vi.advanceTimersByTimeAsync(4 * 60 * MINUTE);
      const count = (id: string) => made.filter((m) => m === id).length;
      expect(bad.map(count)).toEqual([MAX_TRIES, MAX_TRIES]);
      expect(["s20", "s21"].map(count)).toEqual([0, 0]);
      const good = songs.filter((id) => !bad.includes(id) && id !== "s21");
      expect(good.map(count)).toEqual(good.map(() => 1));
      expect(timeline.listRegions("s21")).toHaveLength(1);
      service.onModuleDestroy();
    });

    it("stops the run when the plugin goes off, and makes none until it is on again", async () => {
      let songs = ["a"];
      const { service, timeline } = start(async () => songs);
      killTree.mockImplementation((child: EventEmitter) => child.emit("exit", null));
      service.onModuleInit();
      await vi.advanceTimersByTimeAsync(4 * MINUTE);
      setPlugin(timeline, "show-generator", false);
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      expect(killTree).toHaveBeenCalledTimes(1);
      expect(timeline.getAppData("autoShowRuns")).toBeNull();
      setPlugin(timeline, "show-generator", true);
      songs = ["a", "b"];
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      expect(spawn).toHaveBeenCalledTimes(2);
      expect(songOf(1)).toBe("b");
      service.onModuleDestroy();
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
      timeline,
      ...quiet()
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

  it.runIf(process.platform === "win32")(
    "the same library written another way is no other one: its new songs stay new",
    async () => {
      const timeline = new InMemoryTimelineRepository();
      const service = new ShowAutoGenService(
        { getAnalysedIds: async () => ["a", "new"] } as never,
        timeline,
        ...quiet()
      );
      timeline.saveAppData("autoShowKnown", ["a"]);
      timeline.saveAppData("autoShowLibrary", "D:\\Music\\rekordbox");
      try {
        setSavedFolders({ rekordboxDir: "d:/music/rekordbox" });
        await (service as unknown as { tick(): Promise<void> }).tick();
        expect(timeline.getAppData("autoShowKnown")).toEqual(["a"]);
      } finally {
        setSavedFolders({});
      }
    }
  );

  it("gives up on a failing song only after a few tries, and waits between them", () => {
    expect(isHandled({ ok: true, tries: 1 })).toBe(true);
    expect(isHandled({ ok: false, tries: 1 })).toBe(false);
    expect(isHandled({ ok: false, tries: MAX_TRIES })).toBe(true);
    // the next try is set ahead: until then the other songs go first
    const firstSeen = new Map([["failed", 5000]]);
    expect(songsToGenerate(["failed", "b"], new Set(), {}, firstSeen, 1000, 0)).toEqual(["b"]);
    expect(songsToGenerate(["failed"], new Set(), {}, firstSeen, 5000, 0)).toEqual(["failed"]);
    // the clock set back a day: not a day's wait
    const day = 24 * 3600_000;
    expect(songsToGenerate(["a"], new Set(), {}, new Map([["a", day]]), 0, 0)).toEqual(["a"]);
  });
});
