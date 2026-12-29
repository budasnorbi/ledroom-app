import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { spawn, type ChildProcess } from "child_process";
import { app } from "electron";
import fs from "fs";
import os from "os";
import path from "path";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { rekordboxDir, sameLibrary } from "../rekordbox-db/rekordbox-paths";
import { killTree } from "../dependencies/kill-tree";
import { pluginEnabled } from "../plugins/plugins";
import { DeckReaderService, deckHeld } from "./deck-reader.service";
import { TimelineRepository } from "./timeline.repository";
import { TransportService } from "./transport.service";

/** appData: the analysed track IDs already handled (generated, given up, or there at the start). */
const KNOWN_KEY = "autoShowKnown";
/** appData: the rekordbox folder those tracks are in. */
const LIBRARY_KEY = "autoShowLibrary";
/** appData: each automatic run's outcome by song id, for checking what happened. */
const RUNS_KEY = "autoShowRuns";
/** appData: library songs guests asked for that have no show yet, in the order asked. */
const ASKED_KEY = "autoShowAsked";
const TICK_MS = 60_000;
/** rekordbox writes the phrase analysis after the beat grid: a new track waits this long. */
const SETTLE_MS = 2 * 60_000;
/** A failed song is tried this often: the strip's effect list or its phrases may come later. */
export const MAX_TRIES = 3;
const RETRY_MS = 30 * 60_000;
/** A run is stopped after this many ticks: a hung one would hold up all songs after it. Ticks and
 *  not the time, which goes on while the computer sleeps. */
const MAX_RUN_TICKS = 60;
/** Ticks without music before a show is made: a break between two songs is no end of the party. */
const QUIET_TICKS = 5;

/** An automatic run's outcome, as kept in appData. */
interface Run {
  at: string;
  ok: boolean;
  seconds: number;
  error?: string;
  /** Runs of this song so far. */
  tries?: number;
}

/** Whether a song is done with after this run: it worked, or failed often enough. */
export const isHandled = (run: Pick<Run, "ok" | "tries">) =>
  run.ok || (run.tries ?? 1) >= MAX_TRIES;

/**
 * The songs to generate a show for now: analysed, not handled before, without regions
 * (the DJ's own shows are never replaced), and analysed at least `settleMs` ago. `asked` ones
 * go first, in that order, also when handled before.
 */
export function songsToGenerate(
  analysed: string[],
  known: Set<string>,
  withRegions: Record<string, number>,
  firstSeen: Map<string, number>,
  now: number,
  settleMs = SETTLE_MS,
  asked: readonly string[] = []
): string[] {
  const songs = analysed.filter((id) => {
    if ((known.has(id) && !asked.includes(id)) || withRegions[id]) return false;
    // further ahead than a retry: the clock was set back, the song would wait until it is there again
    if (!firstSeen.has(id) || firstSeen.get(id)! > now + RETRY_MS) firstSeen.set(id, now);
    return now - firstSeen.get(id)! >= settleMs;
  });
  const turn = (id: string) => (asked.includes(id) ? asked.indexOf(id) : asked.length);
  return songs.sort((a, b) => turn(a) - turn(b));
}

/**
 * Why a run failed, from what it printed: each program of the chain ends with its stack trace and
 * version, the ones above only say that the one below failed.
 */
function reasonOf(output: string): string {
  const errors = output.split(/\r?\n/).filter((l) => /^[\w.]*(Error|Exception)\b.*?: \S/.test(l));
  const own = errors.findLast((l) => !l.startsWith("Error: Command failed"));
  const reason = own ?? errors.at(-1);
  if (reason) return reason;
  const last = output.trim().split(/\r?\n/).at(-1);
  return `it stopped without saying why${last ? `, at "${last}"` : ""}`;
}

/** The generator, null where it can't run: an installed LEDroom, or its Python not set up. */
export function showGenScript(): string | null {
  if (app.isPackaged) return null;
  const repo = app.getAppPath();
  const script = path.join(repo, "tools", "show-gen", "run.mjs");
  const venv = path.join(repo, ".venv-showgen");
  return fs.existsSync(script) && (fs.existsSync(venv) || process.env.SHOW_GEN_PYTHON)
    ? script
    : null;
}

/**
 * Generates a show's first step, the arrangement (a plain color a part, for the DJ to check
 * before any effects; a guest's request gets the full show at once), in the background for every track rekordbox analyses after this
 * started (song requests, new set tracks), one at a time, with tools/show-gen. Only
 * while developing: the generator, its Python venv and GPU models live in the repo.
 * The library already there on the first run is left alone, and so are the songs that come
 * while the plugin is off, until a guest asks for one (ask()). While music plays the songs wait.
 */
@Injectable()
export class ShowAutoGenService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ShowAutoGenService.name);
  private timer?: NodeJS.Timeout;
  private running?: ChildProcess;
  private runTicks = 0;
  private quietTicks = QUIET_TICKS;
  /** The song an analysis was asked for, while it waits or runs, and why the last one failed. */
  private analysing: string | null = null;
  /** The song whose show is being made. */
  private making: string | null = null;
  private readonly analysisErrors = new Map<string, string>();
  private readonly firstSeen = new Map<string, number>();
  private stopping = false;
  private readonly listeners = new Set<(songId: string) => void>();
  /** Whether a guest asked for this song, also as a download (set by the song requests). */
  requested: (songId: string) => Promise<boolean> = async () => false;

  constructor(
    private readonly rekordbox: RekordboxDBService,
    private readonly timeline: TimelineRepository,
    private readonly decks: DeckReaderService,
    private readonly transport: TransportService
  ) {}

  /** On a deck or in LEDroom's own player. A deck whose position stands still gives no sound. */
  private musicPlays(): boolean {
    const onDeck = this.decks.getDecks().some((d) => d?.playing && !deckHeld(d));
    return onDeck || this.transport.isPlaying();
  }

  /** Told when a song got its show (written by the generator's own process). */
  onGenerated(listener: (songId: string) => void): void {
    this.listeners.add(listener);
  }

  /** A guest asked for a song of the library: it gets a show too, if it has none, before the others. */
  ask(songId: string): void {
    if (!showGenScript() || !pluginEnabled(this.timeline, "show-generator")) return;
    if (this.timeline.listRegions(songId).length) return;
    const asked = this.asked();
    if (!asked.includes(songId)) this.timeline.saveAppData(ASKED_KEY, [...asked, songId]);
    // given up on, or waiting for its next try: now, with all its tries
    const { [songId]: _run, ...runs } = this.runs();
    this.timeline.saveAppData(RUNS_KEY, runs);
    const known = (this.timeline.getAppData(KNOWN_KEY) ?? []) as string[];
    if (known.includes(songId) || this.firstSeen.get(songId)! > Date.now())
      this.firstSeen.set(songId, 0); // analysed long ago: nothing to wait for
  }

  /** The request was taken off the list, or its song has a show. */
  forget(songId: string): void {
    const asked = this.asked();
    if (asked.includes(songId))
      this.timeline.saveAppData(
        ASKED_KEY,
        asked.filter((id) => id !== songId)
      );
  }

  private asked(): string[] {
    return (this.timeline.getAppData(ASKED_KEY) ?? []) as string[];
  }

  private runs(): Record<string, Run> {
    return (this.timeline.getAppData(RUNS_KEY) ?? {}) as Record<string, Run>;
  }

  /** Analyses a song for the curves from its music (song-patterns.ts); a show being made goes first. */
  async analyse(songId: string): Promise<void> {
    if (!showGenScript()) throw new Error("The song analysis is not set up on this computer");
    if (this.analysing) {
      if (this.analysing === songId) return;
      throw new Error("Another song is being analysed: try again when it is done");
    }
    if (this.running) throw new Error("A show is being made: try again when it is done");
    this.analysisErrors.delete(songId);
    let output = "";
    const child = this.start(
      [songId, "--analyse"],
      (text) => (output = (output + text).slice(-8000))
    );
    this.analysing = songId; // not before: a start Windows refuses throws
    const done = (error?: string) => {
      if (this.running !== child) return; // "error" and "exit" can both come
      this.running = undefined;
      this.analysing = null;
      if (error === undefined || this.stopping) return;
      this.logger.warn(`Analysis of ${songId} failed: ${error}`);
      this.analysisErrors.set(songId, error);
    };
    child.on("error", (e) => done(e.message));
    child.on("exit", (code) => done(code === 0 ? undefined : this.failure(output)));
  }

  /**
   * Makes the song another show, with other effects than its last ones; the parts the DJ changed or
   * picked stay. `marked`: only the parts they marked as off change. `arranged`: the first full show, on
   * the arrangement they approved. Done when it is written; the app takes it as an undo step.
   */
  async again(songId: string, how: "again" | "marked" | "arranged" = "again"): Promise<void> {
    if (!showGenScript()) throw new Error("LEDroom makes no shows on this computer");
    if (!pluginEnabled(this.timeline, "show-generator"))
      throw new Error("The show generator is switched off in Settings");
    if (this.running)
      throw new Error("A song is being analysed or gets its show: try again when it is done");
    let output = "";
    const child = this.start(
      [songId, "--reuse", "--write", `--${how}`],
      (text) => (output = (output + text).slice(-8000))
    );
    this.making = songId;
    await new Promise<void>((resolve, reject) => {
      const done = (error?: string) => {
        if (this.running !== child) return; // "error" and "exit" can both come
        this.running = undefined;
        this.making = null;
        if (error === undefined && output.includes(": not written,"))
          error = {
            marked: "What was marked as off is not in the show any more",
            arranged: "The song has no plain-color arrangement any more",
            again: "This show was made by hand: it is left as it is"
          }[how];
        if (error !== undefined) return reject(new Error(error));
        for (const listener of this.listeners) listener(songId);
        resolve();
      };
      child.on("error", (e) => done(e.message));
      child.on("exit", (code) => done(code === 0 ? undefined : this.failure(output)));
    });
  }

  private failure(output: string): string {
    this.logger.debug(output.trim()); // the DJ is only told the reason
    if (this.runTicks < MAX_RUN_TICKS) return reasonOf(output);
    return `Error: stopped, it was not done after ${MAX_RUN_TICKS} minutes`;
  }

  /** `available`: the analysis can run on this computer at all. */
  analysisState(songId: string): { available: boolean; running: boolean; error: string | null } {
    return {
      available: !!showGenScript(),
      running: this.analysing === songId,
      error: this.analysisErrors.get(songId) ?? null
    };
  }

  /** Why a song has no show, for the DJ; `failed`: making it went wrong. */
  noShowReason(songId: string): { text: string; failed: boolean } {
    const because = (text: string, failed = false) => ({ text, failed });
    if (!showGenScript()) return because("LEDroom makes no shows by itself on this computer");
    if (!pluginEnabled(this.timeline, "show-generator"))
      return because("The show generator is switched off in Settings");
    if (this.making === songId) return because("Its show is being made");
    const run = this.runs()[songId];
    if (run && !run.ok) {
      const next = isHandled(run) ? `given up after ${run.tries} tries` : "it is tried again";
      const error = run.error ?? "";
      // earlier versions kept all that was printed
      const reason = error.includes("\n") ? reasonOf(error) : error;
      return because(`Making its show failed, ${next}: ${reason}`, true);
    }
    const known = (this.timeline.getAppData(KNOWN_KEY) ?? []) as string[];
    if (known.includes(songId) && !this.asked().includes(songId))
      return because("None is made by itself: the song is not new, or its show was deleted");
    return because("Its show is made once no music plays");
  }

  onModuleInit() {
    if (!showGenScript()) return;
    this.timer = setInterval(() => this.tick().catch((e) => this.logger.warn(String(e))), TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    if (this.running) killTree(this.running); // its Python too
  }

  private async tick() {
    this.quietTicks = this.musicPlays() ? 0 : this.quietTicks + 1;
    if (this.running) {
      const off = !this.analysing && !pluginEnabled(this.timeline, "show-generator");
      if (++this.runTicks >= MAX_RUN_TICKS || off) killTree(this.running);
      return;
    }
    // before the songs are read: another one picked meanwhile must not pass for this one's
    const library = rekordboxDir();
    const analysed = await this.rekordbox.getAnalysedIds();
    if (this.running || this.stopping) return; // a slow read: the next tick was here first, or LEDroom quits
    const knownList = this.timeline.getAppData(KNOWN_KEY) as string[] | undefined;
    const lastLibrary = this.timeline.getAppData(LIBRARY_KEY) as string | undefined;
    if (lastLibrary !== library) this.timeline.saveAppData(LIBRARY_KEY, library);
    const enabled = pluginEnabled(this.timeline, "show-generator");
    if (!enabled || !knownList || (lastLibrary && !sameLibrary(lastLibrary, library))) {
      // first run, another library picked or the plugin off: what is in it now is not new
      const all = new Set([...(knownList ?? []), ...analysed]);
      if (all.size !== knownList?.length) this.timeline.saveAppData(KNOWN_KEY, [...all]);
      return;
    }
    const withRegions = this.timeline.countRegionsBySong();
    // a show the DJ makes counts as handled: cleared later, the song stays empty
    const knownSet = new Set(knownList);
    const own = analysed.filter((id) => withRegions[id] && !knownSet.has(id));
    if (own.length) this.timeline.saveAppData(KNOWN_KEY, [...knownList, ...own]);
    for (const id of this.asked()) if (withRegions[id]) this.forget(id);
    const [next] = songsToGenerate(
      analysed,
      new Set(knownList),
      withRegions,
      this.firstSeen,
      Date.now(),
      SETTLE_MS,
      this.asked()
    );
    if (!next) return;
    // a run takes the graphics card and much of the processor, which the music and its lights need
    if (this.quietTicks >= QUIET_TICKS) {
      const full = this.asked().includes(next) || (await this.requested(next));
      if (this.running || this.stopping) return; // an analysis was asked for meanwhile
      await this.generate(next, full);
    } else if (!this.quietTicks) this.logger.debug(`The show for ${next} waits: music plays`);
  }

  /** Electron as Node: run.mjs runs the analysis and writes the show into LEDroom's DB. */
  private start(args: string[], onOutput: (text: string) => void): ChildProcess {
    const child = spawn(process.execPath, [showGenScript()!, ...args], {
      cwd: app.getAppPath(),
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        LEDROOM_USER_DATA: app.getPath("userData")
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    this.running = child;
    this.runTicks = 0;
    // its own processes take this over: a party may be on, rekordbox goes first
    try {
      if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // gone already
    }
    child.stdout?.on("data", (chunk: Buffer) => onOutput(chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => onOutput(chunk.toString()));
    return child;
  }

  private generate(songId: string, full: boolean): Promise<void> {
    this.logger.log(`Generating a show for new track ${songId}`);
    const started = Date.now();
    let output = "";
    return new Promise((resolve) => {
      let child: ChildProcess | undefined;
      const done = (ok: boolean, error?: string) => {
        if (this.running !== child) return; // "error" and "exit" can both come
        this.running = undefined;
        this.making = null;
        // stopped by the app quitting (tried again on the next start) or the plugin going off
        if (this.stopping || (!ok && !pluginEnabled(this.timeline, "show-generator")))
          return resolve();
        this.firstSeen.set(songId, Date.now() + RETRY_MS); // other songs go first
        // a terminal is making this song's show: not one of its tries
        if (error?.includes("Error: Already running for")) return resolve();
        try {
          const runs = this.runs();
          const run: Run = {
            at: new Date().toISOString(),
            ok,
            seconds: (Date.now() - started) / 1000,
            error,
            tries: (runs[songId]?.tries ?? 0) + 1
          };
          runs[songId] = run;
          this.timeline.saveAppData(RUNS_KEY, runs);
          if (isHandled(run)) {
            const known = (this.timeline.getAppData(KNOWN_KEY) ?? []) as string[];
            this.timeline.saveAppData(KNOWN_KEY, [...new Set([...known, songId])]);
            this.forget(songId);
          }
        } catch (e) {
          this.logger.warn(`Show run of ${songId} not saved: ${e}`); // the disk is full
        }
        if (ok) {
          this.logger.log(`Show generated for ${songId}`);
          for (const listener of this.listeners) listener(songId);
        } else this.logger.warn(`Show generation failed for ${songId}: ${error}`);
        resolve();
      };
      try {
        child = this.start(
          [songId, ...(full ? [] : ["--arrangement"]), "--write", "--if-empty"],
          (text) => (output = (output + text).slice(-8000))
        );
      } catch (e) {
        return done(false, (e as Error).message); // Windows refused to start it: one of its tries
      }
      this.making = songId;
      child.on("error", (e) => done(false, e.message));
      child.on("exit", (code) => done(code === 0, code === 0 ? undefined : this.failure(output)));
    });
  }
}
