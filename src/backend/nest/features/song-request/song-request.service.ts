import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { execFile } from "child_process";
import { app, shell } from "electron";
import fs from "fs";
import path from "path";
import {
  createSongRequestServer,
  DEFAULT_SETTINGS,
  expandHome,
  type CatalogPage,
  type QrInfo,
  type RequestList,
  type SongCatalog,
  type SongRequestServer,
  type SongRequestSettings
} from "./server";
import { DeckReaderService } from "../led/deck-reader.service";
import { HostSchema } from "../led/led.schemas";
import { ShowAutoGenService } from "../led/show-auto-gen.service";
import { TimelineRepository } from "../led/timeline.repository";
import { writeFileAtomic } from "../song-analysis/data-dir";
import { findTool, toolBinDir } from "../dependencies/tool-bin";
import type { LibraryTrack } from "../set-builder/set-builder.schemas";
import { SetBuilderService } from "../set-builder/set-builder.service";
import { matchLibrary, searchCatalog } from "./catalog";
import { PlayedTonight } from "./played-tonight";
import {
  DEFAULT_REKORDBOX_PLAYLIST,
  RekordboxPlaylist,
  type WaitingFile
} from "./rekordbox-playlist";
import { RequestOverlay } from "./request-overlay";
import z from "zod";

/** Song request settings the Song Requests tab may save (server.ts). */
export const SongRequestSettingsSchema = z
  .object({
    outDir: z.string().trim().min(1).max(500),
    guestPort: z.number().int().min(1024).max(65535),
    tunnel: z.enum(["tailscale", "none"]),
    guestHost: HostSchema.transform((host) => host.replace(/:\d+$/, "")).pipe(z.string().max(100)),
    maxDurationSec: z.number().int().min(60).max(7200),
    rateMax: z.number().int().min(1).max(1000),
    rateAttempts: z.number().int().min(1).max(1000),
    rateGlobal: z.number().int().min(1).max(10000),
    ratePreview: z.number().int().min(1).max(1000),
    ratePreviewGlobal: z.number().int().min(1).max(10000),
    maxQueued: z.number().int().min(1).max(1000),
    downloadTimeoutSec: z.number().int().min(30).max(3600),
    ytdlp: z.string().trim().min(1).max(500),
    rateLibrary: z.number().int().min(1).max(1000),
    alertOverlay: z.boolean()
  })
  .partial();

/** Key of the song request state in the app DB (app_settings); song-request.json before. */
const STORE_KEY = "songRequest";

/** What LEDroom keeps for the song request server (app DB, see STORE_KEY). */
interface Stored {
  settings: SongRequestSettings;
  /** The download folder was chosen (setup card, settings form, or an install from before it). */
  setupDone?: boolean;
  /** Secret inside the QR code; "" until the first start makes one. */
  partyKey: string;
  /** Tracks played tonight, { songId: epoch ms } (see PlayedTonight). */
  played?: Record<string, number>;
  /** Requests paused by the DJ (the guest page stays up). */
  paused?: boolean;
  /** Files not in rekordbox yet (see RekordboxPlaylist). */
  waiting?: WaitingFile[];
}

/** State of the public address (Tailscale Funnel). */
export interface TunnelState {
  mode: "tailscale" | "none";
  /** Funnel is publishing the guest page right now (LEDroom turns it off again on stop). */
  funnelOn: boolean;
  publicUrl: string | null;
  /** Why there is no public address, when there should be one. */
  message: string | null;
}

export interface SongRequestStatus {
  running: boolean;
  /** Last start failure (port taken...), cleared by the next start. */
  error: string | null;
  /** Address of the guest page on the WiFi (LAN). */
  lanUrl: string | null;
  tunnel: TunnelState;
  ytdlp: { path: string | null; version: string | null };
  /** song-request/web/dist exists (else guests get a 404 after scanning). */
  guestPageBuilt: boolean;
  settings: SongRequestSettings;
  paused: boolean;
}

/** .env names of the old standalone server (request-song) -> settings. */
const LEGACY_ENV: Record<string, keyof SongRequestSettings> = {
  OUT_DIR: "outDir",
  GUEST_PORT: "guestPort",
  TUNNEL: "tunnel",
  GUEST_HOST: "guestHost",
  MAX_DURATION_SEC: "maxDurationSec",
  RATE_MAX: "rateMax",
  RATE_ATTEMPTS: "rateAttempts",
  RATE_GLOBAL: "rateGlobal",
  RATE_PREVIEW: "ratePreview",
  RATE_PREVIEW_GLOBAL: "ratePreviewGlobal",
  MAX_QUEUED: "maxQueued",
  DOWNLOAD_TIMEOUT_SEC: "downloadTimeoutSec",
  YTDLP: "ytdlp"
};

const run = (file: string, args: string[], timeout = 20_000) =>
  new Promise<{ ok: boolean; out: string; stdout: string }>((resolve) => {
    // SHLVL: Tailscale.app's binary acts as the CLI only when started from a shell, and LEDroom
    // started from the Dock has none ("The Tailscale GUI failed to start")
    const env = { ...process.env, SHLVL: process.env.SHLVL ?? "1" };
    try {
      execFile(
        file,
        args,
        { timeout, windowsHide: true, encoding: "utf8", env },
        (err, stdout, stderr) =>
          // stdout alone for machine-readable output (tailscale status --json warns on stderr)
          resolve({ ok: !err, out: `${stdout ?? ""}${stderr ?? ""}`.trim(), stdout: stdout ?? "" })
      );
    } catch (err) {
      // a damaged or wrong file is thrown, not passed to the callback
      resolve({ ok: false, out: (err as Error).message, stdout: "" });
    }
  });

/**
 * Runs the party song request server (server.ts) inside LEDroom:
 * the guest page phones open from the QR code, the download queue, and the
 * public address through Tailscale Funnel. The Song Requests tab is its DJ panel.
 */
@Injectable()
export class SongRequestService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("SongRequest");
  private readonly dir = SongRequestService.userDir();
  private readonly storeFile = path.join(this.dir, "song-request.json");
  private readonly dataFile = path.join(this.dir, "song-requests.json");
  private stored: Stored;
  private server: SongRequestServer | null = null;
  private error: string | null = null;
  private tunnel: TunnelState = {
    mode: "tailscale",
    funnelOn: false,
    publicUrl: null,
    message: null
  };
  private busy: Promise<unknown> = Promise.resolve();
  /** `yt-dlp --version` per executable path (the status is polled every few seconds). */
  private ytdlpVersion: { path: string; version: string | null } | null = null;
  /** The deck track the catalog's key follows (kept while it stays loaded, see nowPlaying). */
  private nowSongId: string | null = null;
  private readonly played: PlayedTonight;
  private unsubscribeDecks: (() => void) | null = null;
  private readonly overlay = new RequestOverlay();
  /**
   * Library picks go into rekordbox's "Party Requests" playlist through StemMixer (cues kept).
   * Downloads don't: the StemMixer watch folder imports them (once: one still in the folder from
   * an earlier party goes in here).
   */
  private readonly rekordbox = new RekordboxPlaylist({
    load: () => DEFAULT_REKORDBOX_PLAYLIST,
    save: () => undefined,
    report: () => undefined, // the outcome is logged
    saveWaiting: (waiting) => {
      this.stored.waiting = waiting;
      this.save();
    },
    log: (msg) => this.logger.log(msg)
  });
  /** The library once read (for the key playing now and played marks without waiting). */
  private library: LibraryTrack[] | null = null;
  /** Deck tracks not in the library as read, that it was read again for. */
  private readonly looked = new Set<string>();

  /** All optional: tests construct the service without the library, the decks and the app DB (song-request.json then). */
  constructor(
    private readonly setBuilder?: SetBuilderService,
    private readonly decks?: DeckReaderService,
    private readonly store?: TimelineRepository,
    private readonly shows?: ShowAutoGenService
  ) {
    this.stored = this.load();
    this.played = new PlayedTonight(this.stored.played);
  }

  async onModuleInit(): Promise<void> {
    if (this.shows)
      this.shows.requested = async (songId) => {
        // read again: a download is in it only since rekordbox took it
        this.library = (await this.setBuilder?.refresh()) ?? this.library;
        const songIdOf = this.songIds();
        // also those taken off the list since
        return this.savedRequests().some((r) => songIdOf(r) === songId);
      };
    const decks = this.decks;
    if (decks) {
      this.unsubscribeDecks = decks.onChange(() => {
        this.findNewSongs(decks.getDecks());
        if (!this.played.update(decks.getDecks(), Date.now())) return;
        this.stored.played = this.played.toJSON();
        this.save();
      });
    }
    this.setBuilder
      ?.getLibrary()
      .then((l) => (this.library = l))
      .catch(() => undefined);
  }

  /** A song imported since the library was read is on a deck: read the library again, once per song. */
  private findNewSongs(decks: readonly ({ songId: string | null } | null)[]): void {
    const library = this.library;
    if (!library) return;
    const ids = decks.flatMap((d) => (d?.songId && !this.looked.has(d.songId) ? [d.songId] : []));
    if (!ids.length) return;
    ids.forEach((id) => this.looked.add(id));
    if (ids.every((id) => library.some((t) => t.id === id))) return;
    this.setBuilder
      ?.refresh()
      .then((l) => (this.library = l))
      .catch(() => undefined); // logged there
  }

  async onModuleDestroy(): Promise<void> {
    this.unsubscribeDecks?.();
    this.unsubscribeDecks = null;
    await this.stop();
    this.overlay.destroy();
  }

  private static userDir(): string {
    try {
      return app.getPath("userData");
    } catch {
      return process.cwd(); // not under Electron (tests)
    }
  }

  /** The built guest page: next to the app when packaged, song-request/web/dist in development. */
  private static webDist(): string {
    try {
      if (app.isPackaged) return path.join(process.resourcesPath, "song-request-web");
      return path.join(app.getAppPath(), "song-request", "web", "dist");
    } catch {
      return path.join(process.cwd(), "song-request", "web", "dist");
    }
  }

  // ---------- settings ----------

  private load(): Stored {
    const saved = this.store?.getAppData(STORE_KEY) as Partial<Stored> | null | undefined;
    if (saved) return SongRequestService.complete(saved, !!saved.setupDone);
    let stored: Stored;
    try {
      // an install from before the app DB: its folder counts as chosen
      const s = JSON.parse(fs.readFileSync(this.storeFile, "utf8")) as Partial<Stored>;
      stored = SongRequestService.complete(s, s.setupDone ?? true);
    } catch {
      return this.importLegacy();
    }
    // moved into the app DB once; song-request.json stays as a backup
    if (this.store) this.save(stored);
    return stored;
  }

  private static complete(s: Partial<Stored>, setupDone: boolean): Stored {
    return {
      settings: { ...DEFAULT_SETTINGS, ...s.settings },
      setupDone,
      partyKey: s.partyKey ?? "",
      played: s.played ?? {},
      paused: s.paused ?? false,
      waiting: s.waiting ?? []
    };
  }

  /** False until the download folder is chosen: the tab shows its setup card. */
  /** The download folder was saved since the app started (AppConfigService's setup preview). */
  outDirSavedThisRun = false;

  isSetUp(): boolean {
    return !!this.stored.setupDone;
  }

  /**
   * First run (no saved settings yet): start from the old standalone server's
   * song-request/.env and requests.json (both git-ignored). After that the tab
   * owns the settings.
   */
  private importLegacy(): Stored {
    const stored: Stored = { settings: { ...DEFAULT_SETTINGS }, partyKey: "" };
    let appDir: string;
    try {
      appDir = app.getAppPath();
    } catch {
      return stored;
    }
    const legacyDir = path.join(appDir, "song-request");
    let imported = false;
    let env = "";
    try {
      env = fs.readFileSync(path.join(legacyDir, ".env"), "utf8");
    } catch {
      // no old .env
    }
    for (const line of env.split(/\r?\n/)) {
      const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m || !m[2]) continue;
      const name = m[1];
      if (name === "PARTY_KEY") stored.partyKey = m[2];
      const key = LEGACY_ENV[name];
      if (!key) continue;
      const def = DEFAULT_SETTINGS[key];
      (stored.settings as unknown as Record<string, unknown>)[key] =
        typeof def === "number" ? Number(m[2]) || def : m[2];
      imported = true;
    }
    if (imported || stored.partyKey) {
      stored.setupDone = true; // the old standalone server's folder
      if (stored.settings.tunnel !== "none") stored.settings.tunnel = "tailscale";
      this.logger.log("took the first song request settings from song-request/.env");
    }
    try {
      if (!fs.existsSync(this.dataFile)) {
        fs.mkdirSync(this.dir, { recursive: true });
        fs.copyFileSync(path.join(legacyDir, "requests.json"), this.dataFile);
        this.logger.log("imported the old request list (song-request/requests.json)");
      }
    } catch {
      // no old request list
    }
    this.save(stored);
    return stored;
  }

  private save(stored = this.stored): void {
    try {
      if (this.store) return this.store.saveAppData(STORE_KEY, stored);
      fs.mkdirSync(this.dir, { recursive: true });
      writeFileAtomic(this.storeFile, JSON.stringify(stored, null, 2));
    } catch (err) {
      this.logger.warn(`settings not saved: ${(err as Error).message}`);
    }
  }

  /** Saves new settings; a running server restarts with them. */
  async saveSettings(settings: Partial<SongRequestSettings>): Promise<void> {
    if (settings.outDir !== undefined) {
      const dir = expandHome(settings.outDir);
      // else it would be made wherever LEDroom was started from
      if (!path.isAbsolute(dir))
        throw new Error(`Give the whole path of the download folder, not only "${dir}"`);
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
      } catch (err) {
        throw new Error(`Can't use ${dir} as the download folder: ${(err as Error).message}`, {
          cause: err
        });
      }
      this.stored.setupDone = true;
      this.outDirSavedThisRun = true;
    }
    this.stored.settings = { ...this.stored.settings, ...settings };
    this.save();
    // inside the queue: a start still running picks the new settings up too
    await this.serial(async () => {
      // failed to start (a taken port): again, these settings may put it right
      if (!this.server && !this.error) return;
      await this.doStop();
      await this.doStart();
    });
  }

  // ---------- tools ----------

  /** yt-dlp: the configured command, else LEDroom's bin folder, PATH or a `pip install --user` copy. */
  private findYtdlp(): string | null {
    const configured = this.stored.settings.ytdlp || "yt-dlp";
    if (path.isAbsolute(configured)) return fs.existsSync(configured) ? configured : null;
    return findTool(configured);
  }

  private findTailscale(): string | null {
    return findTool("tailscale");
  }

  /** Updates yt-dlp (YouTube breaks old versions often); returns its output. */
  async updateYtdlp(): Promise<{ ok: boolean; output: string }> {
    const ytdlp = this.findYtdlp();
    if (!ytdlp) return { ok: false, output: "yt-dlp not found" };
    // on macOS `python` can be Python 2, or missing
    const python = process.platform === "win32" ? "python" : "python3";
    const r = /python/i.test(ytdlp)
      ? await run(python, ["-m", "pip", "install", "--user", "-U", "-q", "yt-dlp"], 180_000)
      : await run(ytdlp, ["-U"], 180_000);
    this.ytdlpVersion = null; // read the new version on the next status
    return { ok: r.ok, output: r.out || (r.ok ? "up to date" : "update failed") };
  }

  // ---------- tunnel ----------

  /** Publishes the guest port with Tailscale Funnel; the public address, or why not. */
  private async startFunnel(port: number): Promise<void> {
    const tailscale = this.findTailscale();
    if (!tailscale) {
      this.tunnel.message = "Tailscale is not installed: guests must be on the same WiFi.";
      return;
    }
    const st = await run(tailscale, ["status", "--json"]);
    let dns: string;
    try {
      const status = JSON.parse(st.stdout) as {
        BackendState?: string;
        Self?: { DNSName?: string };
      };
      if (status.BackendState !== "Running") {
        this.tunnel.message = `Tailscale is ${status.BackendState ?? "not running"}: open Tailscale and log in.`;
        return;
      }
      dns = (status.Self?.DNSName ?? "").replace(/\.$/, "");
    } catch {
      this.tunnel.message = "Tailscale did not answer.";
      return;
    }
    const r = await run(tailscale, ["funnel", "--bg", String(port)], 30_000);
    if (!r.ok || !dns) {
      // first use: Tailscale prints a login.tailscale.com link to enable Funnel
      const link = /https:\/\/login\.tailscale\.com\S*/.exec(r.out)?.[0];
      this.tunnel.message = link
        ? `Enable Funnel once for this laptop: ${link}`
        : `tailscale funnel failed${r.out ? `: ${r.out.split(/\r?\n/).pop()}` : ""}`;
      return;
    }
    this.tunnel.funnelOn = true;
    this.tunnel.publicUrl = `https://${dns}`;
  }

  private async stopFunnel(): Promise<void> {
    if (!this.tunnel.funnelOn) return;
    const tailscale = this.findTailscale();
    if (tailscale) await run(tailscale, ["funnel", "--https=443", "off"]);
    this.tunnel.funnelOn = false;
  }

  // ---------- start / stop ----------

  /** Serializes start/stop/restart (settings saves may arrive while a start runs). */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.busy.then(fn, fn);
    this.busy = next.catch(() => undefined);
    return next;
  }

  start(): Promise<void> {
    return this.serial(() => this.doStart());
  }

  stop(): Promise<void> {
    return this.serial(() => this.doStop());
  }

  private async doStart(): Promise<void> {
    if (this.server) return;
    this.error = null;
    const s = this.stored.settings;
    this.tunnel = {
      mode: s.tunnel,
      funnelOn: false,
      publicUrl: null,
      message: null
    };
    // the public address is Tailscale Funnel's only (a publicUrl saved by older versions is ignored)
    if (s.tunnel === "tailscale") await this.startFunnel(s.guestPort);

    const ytdlp = this.findYtdlp();
    // yt-dlp needs ffmpeg (and deno for YouTube); a user Python's Scripts folder may hold both.
    // Started from Finder, macOS apps get no Homebrew folders on PATH: add the ones searched above.
    const toolDirs = [
      ...(ytdlp ? [path.dirname(ytdlp)] : []),
      toolBinDir(),
      ...(process.platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin"] : [])
    ];
    for (const dir of toolDirs.reverse()) {
      if (!process.env.PATH?.split(path.delimiter).includes(dir))
        process.env.PATH = `${dir}${path.delimiter}${process.env.PATH ?? ""}`;
    }
    const server = createSongRequestServer({
      settings: { ...s, publicUrl: this.tunnel.publicUrl ?? "", ytdlp: ytdlp ?? s.ytdlp },
      partyKey: this.stored.partyKey,
      onPartyKey: (key) => {
        this.stored.partyKey = key;
        this.save();
      },
      dataFile: this.dataFile,
      webDist: SongRequestService.webDist(),
      log: (msg) => this.logger.log(msg),
      catalog: this.catalog(),
      onRequest: (alert) => {
        if (this.stored.settings.alertOverlay !== false) this.overlay.notify(alert);
        const made = this.server?.listRequests().requests.find((r) => r.id === alert.id);
        if (made?.file && (alert.source === "library" || made.skipped))
          this.rekordbox.add(alert.id, made.file);
        // a song of the library gets its show before it is played; a download is a new track
        // there and gets one by itself
        if (made)
          void this.trackOf(made)
            .then((songId) => songId && this.shows?.ask(songId))
            .catch((e: Error) => this.logger.warn(`no show asked for #${alert.id}: ${e.message}`));
      },
      paused: this.stored.paused ?? false
    });
    try {
      await server.start();
      this.server = server;
      this.rekordbox.resume(this.stored.waiting ?? []);
      // YouTube breaks old yt-dlp versions often: update in the background on every start
      if (ytdlp)
        void this.updateYtdlp().then((r) =>
          this.logger.log(`[yt-dlp] ${r.output.split("\n").at(-1)}`)
        );
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      this.error =
        e.code === "EADDRINUSE"
          ? `Port ${s.guestPort} is already in use (is the old song request server still running?)`
          : e.message;
      this.logger.warn(`not started: ${this.error}`);
      await server.stop();
      await this.stopFunnel();
      throw new Error(this.error, { cause: err });
    }
  }

  private async doStop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server) await server.stop();
    await this.stopFunnel();
  }

  // ---------- the library guests browse ----------

  /**
   * The deck track that sets the key: of the playing decks the one with the
   * fader furthest up, the current one on a tie (both up mid-mix) so the key
   * doesn't flip back and forth. When nothing plays, the last one while it is
   * still loaded (a pause between tracks).
   */
  private nowPlaying(): { songId: string | null; loaded: Set<string> } {
    const decks = (this.decks?.getDecks() ?? []).filter((d) => d?.songId);
    const loaded = new Set(decks.map((d) => d!.songId!));
    const live = decks.filter((d) => d!.playing && d!.fader > 0.05);
    if (live.length) {
      const top = Math.max(...live.map((d) => d!.fader));
      const best = live.filter((d) => d!.fader >= top - 0.05).map((d) => d!.songId!);
      if (!this.nowSongId || !best.includes(this.nowSongId)) this.nowSongId = best[0];
    } else if (this.nowSongId && !loaded.has(this.nowSongId)) {
      this.nowSongId = null;
    }
    return { songId: this.nowSongId, loaded };
  }

  /** The rekordbox collection for the guest page; none without the set builder (tests). */
  private catalog(): SongCatalog | undefined {
    const setBuilder = this.setBuilder;
    if (!setBuilder) return undefined;
    return {
      search: async (q, offset, limit): Promise<CatalogPage> => {
        const library = await setBuilder.getLibrary();
        this.library = library;
        const { songId, loaded } = this.nowPlaying();
        const now = (songId && library.find((t) => t.id === songId)) || null;
        const exclude = this.played.ids();
        for (const id of loaded) exclude.add(id);
        return searchCatalog(library, { q, now, exclude, offset, limit });
      },
      get: async (id) => {
        const t = (await setBuilder.getLibrary()).find((x) => x.id === id);
        if (!t || !t.title) return null;
        return {
          title: t.title,
          artist: t.artist,
          key: t.camelot,
          bpm: t.bpm ? Math.round(t.bpm) : null,
          file: t.filePath,
          played: this.played.has(id)
        };
      },
      cover: async (id) => {
        const url = (await setBuilder.getLibrary()).find((x) => x.id === id)?.imageUrl;
        // image:///C:/... (Windows) or image:////Users/... (macOS), see toFileUrl
        return url ? decodeURIComponent(url.slice("image:///".length)) : null;
      },
      match: async (song) => matchLibrary(await setBuilder.getLibrary(), song)
    };
  }

  // ---------- DJ panel ----------

  async status(): Promise<SongRequestStatus> {
    const ytdlp = this.findYtdlp();
    if (ytdlp && this.ytdlpVersion?.path !== ytdlp) {
      const v = await run(ytdlp, ["--version"], 10_000);
      this.ytdlpVersion = { path: ytdlp, version: v.ok ? v.stdout.trim().split(/\r?\n/)[0] : null };
    }
    return {
      running: !!this.server,
      error: this.error,
      lanUrl: this.server?.lanUrl() ?? null,
      tunnel: this.tunnel,
      ytdlp: { path: ytdlp, version: ytdlp ? (this.ytdlpVersion?.version ?? null) : null },
      guestPageBuilt: fs.existsSync(path.join(SongRequestService.webDist(), "index.html")),
      settings: this.stored.settings,
      paused: this.stored.paused ?? false
    };
  }

  /**
   * The request list (read from disk while the server is stopped), with
   * `played` on requests whose song played tonight: library picks by their
   * track, downloads once imported into rekordbox (by file path).
   */
  list(): RequestList & { requests: { played?: boolean }[] } {
    const list = this.rawList();
    const songIdOf = this.songIds();
    return {
      ...list,
      requests: list.requests.map((r) => {
        const id = songIdOf(r);
        return id && this.played.has(id) ? { ...r, played: true } : r;
      })
    };
  }

  /** Finds a request's track in rekordbox: a library pick's own, a download's by its file. */
  private songIds(): (r: { tag: string; file?: string | null }) => string | undefined {
    const slashes = (file: string) => file.replace(/\\/g, "/").toLowerCase();
    const byPath = new Map((this.library ?? []).map((t) => [slashes(t.filePath), t.id]));
    return (r) =>
      r.tag.startsWith("rb-") ? r.tag.slice(3) : r.file ? byPath.get(slashes(r.file)) : undefined;
  }

  /** The request's track in the library as it is now. */
  private async trackOf(r: { tag: string; file?: string | null }): Promise<string | undefined> {
    this.library = (await this.setBuilder?.getLibrary()) ?? this.library;
    return this.songIds()(r);
  }

  /** All requests as the server keeps them, the hidden ones too. */
  private savedRequests() {
    try {
      return JSON.parse(
        fs.readFileSync(this.dataFile, "utf8")
      ) as (RequestList["requests"][number] & {
        hidden?: boolean;
        ip?: string;
        guest?: string;
        voters?: string[];
        voterIps?: string[];
      })[];
    } catch {
      return [];
    }
  }

  private rawList(): RequestList {
    if (this.server) return this.server.listRequests();
    return {
      outDir: this.stored.settings.outDir,
      requests: this.savedRequests()
        .filter((r) => !r.hidden)
        .reverse()
        .map(({ ip: _ip, guest: _g, hidden: _hidden, voters: _voters, voterIps: _vi, ...r }) => r)
    };
  }

  qr(ip: string | null): Promise<QrInfo | null> {
    return this.server ? this.server.qr(ip) : Promise.resolve(null);
  }

  hide(id: number): Promise<void> {
    const { requests } = this.rawList();
    const songIdOf = this.songIds();
    const made = requests.find((r) => r.id === id);
    const songId = made && songIdOf(made);
    // another request of the same song (an old one is tidied away) still wants its show
    if (songId && !requests.some((r) => r.id !== id && songIdOf(r) === songId))
      this.shows?.forget(songId);
    this.rekordbox.forget(id);
    // in line: while new settings restart the server there is none to tell
    return this.serial(async () => this.server?.hide(id));
  }

  /** Pause: the guest page stays up, nothing new is searched or sent. Kept across restarts. */
  setPaused(on: boolean): void {
    this.stored.paused = on;
    this.save();
    this.server?.setPaused(on);
  }

  /** The DJ is looking at the request list: the overlay's unread count goes away. */
  seen(): void {
    this.overlay.clear();
  }

  retry(id: number): Promise<void> {
    return this.serial(async () => this.server?.retry(id));
  }

  rotateKey(): void {
    if (this.server) this.server.rotateKey();
    else {
      this.stored.partyKey = ""; // the next start makes a new one
      this.save();
    }
  }

  async openFolder(): Promise<void> {
    const dir = this.server?.outDir ?? expandHome(this.stored.settings.outDir);
    fs.mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
  }
}
