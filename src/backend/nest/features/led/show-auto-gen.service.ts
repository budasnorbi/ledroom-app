import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { spawn, type ChildProcess } from "child_process";
import { app } from "electron";
import fs from "fs";
import path from "path";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { TimelineRepository } from "./timeline.repository";

/** appData: the analysed track IDs already handled (generated, failed, or there at the start). */
const KNOWN_KEY = "autoShowKnown";
/** appData: each automatic run's outcome by song id, for checking what happened. */
const RUNS_KEY = "autoShowRuns";
const TICK_MS = 60_000;
/** rekordbox writes the phrase analysis after the beat grid: a new track waits this long. */
const SETTLE_MS = 2 * 60_000;

/**
 * The songs to generate a show for now: analysed, not handled before, without regions
 * (the DJ's own shows are never replaced), and analysed at least `settleMs` ago.
 */
export function songsToGenerate(
  analysed: string[],
  known: Set<string>,
  withRegions: Record<string, number>,
  firstSeen: Map<string, number>,
  now: number,
  settleMs = SETTLE_MS
): string[] {
  return analysed.filter((id) => {
    if (known.has(id) || withRegions[id]) return false;
    if (!firstSeen.has(id)) firstSeen.set(id, now);
    return now - firstSeen.get(id)! >= settleMs;
  });
}

/**
 * Generates a show in the background for every track rekordbox analyses after this
 * started (song requests, new set tracks), one at a time, with tools/show-gen. Only
 * while developing: the generator, its Python venv and GPU models live in the repo.
 * The library already there on the first run is left alone.
 */
@Injectable()
export class ShowAutoGenService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ShowAutoGenService.name);
  private timer?: NodeJS.Timeout;
  private running?: ChildProcess;
  private readonly firstSeen = new Map<string, number>();
  private stopping = false;

  constructor(
    private readonly rekordbox: RekordboxDBService,
    private readonly timeline: TimelineRepository
  ) {}

  private get runScript(): string | null {
    if (app.isPackaged) return null;
    const repo = app.getAppPath();
    const script = path.join(repo, "tools", "show-gen", "run.mjs");
    const venv = path.join(repo, ".venv-showgen");
    return fs.existsSync(script) && (fs.existsSync(venv) || process.env.SHOW_GEN_PYTHON)
      ? script
      : null;
  }

  onModuleInit() {
    if (!this.runScript) return;
    this.timer = setInterval(() => this.tick().catch((e) => this.logger.warn(String(e))), TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    this.running?.kill();
  }

  private async tick() {
    if (this.running) return;
    const analysed = await this.rekordbox.getAnalysedIds();
    const knownList = this.timeline.getAppData(KNOWN_KEY) as string[] | undefined;
    if (!knownList) {
      // first run: what is in the library now is not new
      this.timeline.saveAppData(KNOWN_KEY, analysed);
      return;
    }
    const known = new Set(knownList);
    const [next] = songsToGenerate(
      analysed,
      known,
      this.timeline.countRegionsBySong(),
      this.firstSeen,
      Date.now()
    );
    if (next) await this.generate(next, known);
  }

  private generate(songId: string, known: Set<string>): Promise<void> {
    this.logger.log(`Generating a show for new track ${songId}`);
    const started = Date.now();
    let output = "";
    return new Promise((resolve) => {
      // Electron as Node: run.mjs runs the analysis and writes the show into LEDroom's DB
      const child = spawn(process.execPath, [this.runScript!, songId, "--write", "--if-empty"], {
        cwd: app.getAppPath(),
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
      this.running = child;
      const keep = (chunk: Buffer) => (output = (output + chunk.toString()).slice(-2000));
      child.stdout?.on("data", keep);
      child.stderr?.on("data", keep);
      const done = (ok: boolean, error?: string) => {
        if (this.running !== child) return; // "error" and "exit" can both come
        this.running = undefined;
        // stopped by the app quitting: tried again on the next start
        if (this.stopping) return resolve();
        // handled either way: a failing song is not retried every minute
        known.add(songId);
        this.timeline.saveAppData(KNOWN_KEY, [...known]);
        const runs = (this.timeline.getAppData(RUNS_KEY) ?? {}) as Record<string, unknown>;
        runs[songId] = {
          at: new Date().toISOString(),
          ok,
          seconds: (Date.now() - started) / 1000,
          error
        };
        this.timeline.saveAppData(RUNS_KEY, runs);
        if (ok) this.logger.log(`Show generated for ${songId}`);
        else this.logger.warn(`Show generation failed for ${songId}: ${error}`);
        resolve();
      };
      child.on("error", (e) => done(false, e.message));
      child.on("exit", (code) => done(code === 0, code === 0 ? undefined : output.trim()));
    });
  }
}
