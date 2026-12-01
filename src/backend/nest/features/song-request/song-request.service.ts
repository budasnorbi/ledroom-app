import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { execFile } from "child_process";
import { app, safeStorage, shell } from "electron";
import fs from "fs";
import path from "path";
import {
  createSongRequestServer,
  DEFAULT_SETTINGS,
  type CatalogPage,
  type QrInfo,
  type RequestList,
  type SongCatalog,
  type SongRequestServer,
  type SongRequestSettings
} from "song-request";
import { DeckReaderService } from "../led/deck-reader.service";
import type { LibraryTrack } from "../set-builder/set-builder.schemas";
import { SetBuilderService } from "../set-builder/set-builder.service";
import { matchLibrary, searchCatalog } from "./catalog";
import { PlayedTonight } from "./played-tonight";
import { RequestOverlay } from "./request-overlay";
import { SpotifyRequests, type SpotifyStatus, type SpotifyStored } from "./spotify-requests";
import {
  DEFAULT_REKORDBOX_PLAYLIST,
  RekordboxPlaylist,
  type RekordboxPlaylistStatus,
  type RekordboxPlaylistStored
} from "./rekordbox-playlist";

/** What LEDroom keeps for the song request server (user data, song-request.json). */
interface Stored {
  settings: SongRequestSettings;
  /** Secret inside the QR code; "" until the first start makes one. */
  partyKey: string;
  /** Start the guest page together with LEDroom. */
  autoStart: boolean;
  /** Tracks played tonight, { songId: epoch ms } (see PlayedTonight). */
  played?: Record<string, number>;
  /** Tonight's Spotify request playlist (see SpotifyRequests). */
  spotify?: SpotifyStored;
  /** The rekordbox playlist requests go to through StemMixer (see RekordboxPlaylist). */
  rekordbox?: RekordboxPlaylistStored;
  /** Requests paused by the DJ (the guest page stays up). */
  paused?: boolean;
}

const NO_SPOTIFY: SpotifyStored = { clientId: "", party: "", enabled: false };

/** The Spotify refresh token at rest: encrypted with the OS key store where Electron has one. */
const tokenBox = {
  encrypt(s: string): string {
    try {
      if (safeStorage.isEncryptionAvailable())
        return `enc:${safeStorage.encryptString(s).toString("base64")}`;
    } catch {
      // not under Electron (tests)
    }
    return `plain:${s}`;
  },
  decrypt(s: string): string | null {
    try {
      if (s.startsWith("enc:")) return safeStorage.decryptString(Buffer.from(s.slice(4), "base64"));
      if (s.startsWith("plain:")) return s.slice(6);
    } catch {
      // another user / machine: log in again
    }
    return null;
  }
};

/** State of the public address (Tailscale Funnel or another tunnel's publicUrl). */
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
  ffmpeg: boolean;
  tailscale: boolean;
  /** song-request/web/dist exists (else guests get a 404 after scanning). */
  guestPageBuilt: boolean;
  settings: SongRequestSettings;
  autoStart: boolean;
  paused: boolean;
}

/** .env names of the old standalone server (request-song) -> settings. */
const LEGACY_ENV: Record<string, keyof SongRequestSettings> = {
  OUT_DIR: "outDir",
  GUEST_PORT: "guestPort",
  TUNNEL: "tunnel",
  PUBLIC_URL: "publicUrl",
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
    execFile(file, args, { timeout, windowsHide: true, encoding: "utf8" }, (err, stdout, stderr) =>
      // stdout alone for machine-readable output (tailscale status --json warns on stderr)
      resolve({ ok: !err, out: `${stdout ?? ""}${stderr ?? ""}`.trim(), stdout: stdout ?? "" })
    );
  });

/**
 * Runs the party song request server (song-request/server.js) inside LEDroom:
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
  private readonly rekordbox = new RekordboxPlaylist({
    load: () => this.stored.rekordbox ?? DEFAULT_REKORDBOX_PLAYLIST,
    save: (s) => {
      this.stored.rekordbox = s;
      this.save();
    },
    report: (id, result) => this.server?.setRekordbox(id, result),
    log: (msg) => this.logger.log(msg)
  });
  private readonly spotify = new SpotifyRequests({
    load: () => this.stored.spotify ?? NO_SPOTIFY,
    save: (s) => {
      this.stored.spotify = s;
      this.save();
    },
    encrypt: tokenBox.encrypt,
    decrypt: tokenBox.decrypt,
    report: (id, result) => this.server?.setSpotify(id, result),
    log: (msg) => this.logger.log(msg),
    nowKey: () => this.nowKey()
  });
  /** The library once read (for the key playing now and played marks without waiting). */
  private library: LibraryTrack[] | null = null;

  /** Both optional: tests construct the service without the library and the decks. */
  constructor(
    private readonly setBuilder?: SetBuilderService,
    private readonly decks?: DeckReaderService
  ) {
    this.stored = this.load();
    this.played = new PlayedTonight(this.stored.played);
  }

  async onModuleInit(): Promise<void> {
    const decks = this.decks;
    if (decks) {
      this.unsubscribeDecks = decks.onChange(() => {
        if (!this.played.update(decks.getDecks(), Date.now())) return;
        this.stored.played = this.played.toJSON();
        this.save();
        // a new track has been playing for 30 s: tonight's playlist follows its key
        this.spotify.reorder();
      });
    }
    this.setBuilder
      ?.getLibrary()
      .then((l) => (this.library = l))
      .catch(() => undefined);
    if (this.stored.autoStart) await this.start().catch(() => undefined);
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
    try {
      const s = JSON.parse(fs.readFileSync(this.storeFile, "utf8")) as Partial<Stored>;
      return {
        settings: { ...DEFAULT_SETTINGS, ...s.settings },
        partyKey: s.partyKey ?? "",
        autoStart: s.autoStart ?? false,
        played: s.played ?? {},
        ...(s.spotify ? { spotify: s.spotify } : {}),
        ...(s.rekordbox ? { rekordbox: s.rekordbox } : {}),
        paused: s.paused ?? false
      };
    } catch {
      return this.importLegacy();
    }
  }

  /**
   * First run (no song-request.json yet): start from the old standalone server's
   * song-request/.env and requests.json (both git-ignored), then the `SONG_REQUEST_*`
   * values of LEDroom's own .env (see .env.sample), which win. After that the tab
   * owns the settings.
   */
  private importLegacy(): Stored {
    const stored: Stored = { settings: { ...DEFAULT_SETTINGS }, partyKey: "", autoStart: false };
    let appDir: string;
    try {
      appDir = app.getAppPath();
    } catch {
      return stored;
    }
    const legacyDir = path.join(appDir, "song-request");
    const sources = [
      { file: path.join(legacyDir, ".env"), prefix: "" },
      { file: path.join(appDir, ".env"), prefix: "SONG_REQUEST_" }
    ];
    let imported = false;
    for (const { file, prefix } of sources) {
      let env: string;
      try {
        env = fs.readFileSync(file, "utf8");
      } catch {
        continue; // no such .env
      }
      for (const line of env.split(/\r?\n/)) {
        const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (!m || !m[2] || !m[1].startsWith(prefix)) continue;
        const name = m[1].slice(prefix.length);
        if (name === "PARTY_KEY") stored.partyKey = m[2];
        const key = LEGACY_ENV[name];
        if (!key) continue;
        const def = DEFAULT_SETTINGS[key];
        (stored.settings as unknown as Record<string, unknown>)[key] =
          typeof def === "number" ? Number(m[2]) || def : m[2];
        imported = true;
      }
    }
    if (imported || stored.partyKey) {
      if (stored.settings.tunnel !== "none") stored.settings.tunnel = "tailscale";
      // start.ps1 filled PUBLIC_URL from Tailscale at every start; LEDroom does that itself now
      if (stored.settings.tunnel === "tailscale") stored.settings.publicUrl = "";
      this.logger.log("took the first song request settings from .env");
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
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.storeFile, JSON.stringify(stored, null, 2));
    } catch (err) {
      this.logger.warn(`settings not saved: ${(err as Error).message}`);
    }
  }

  /** Saves new settings; a running server restarts with them. */
  async saveSettings(settings: Partial<SongRequestSettings>, autoStart?: boolean): Promise<void> {
    this.stored.settings = { ...this.stored.settings, ...settings };
    if (autoStart !== undefined) this.stored.autoStart = autoStart;
    this.save();
    // inside the queue: a start still running picks the new settings up too
    await this.serial(async () => {
      if (!this.server) return;
      await this.doStop();
      await this.doStart();
    });
  }

  // ---------- tools ----------

  /** yt-dlp: the configured command, else on PATH, else a `pip install --user` copy. */
  private findYtdlp(): string | null {
    const configured = this.stored.settings.ytdlp || "yt-dlp";
    if (path.isAbsolute(configured)) return fs.existsSync(configured) ? configured : null;
    const exe = process.platform === "win32" ? `${configured}.exe` : configured;
    const dirs = (process.env.PATH ?? "").split(path.delimiter);
    if (process.platform === "win32" && process.env.APPDATA) {
      // `python -m pip install --user yt-dlp` (no admin needed) puts it here
      const py = path.join(process.env.APPDATA, "Python");
      try {
        for (const v of fs.readdirSync(py)) dirs.push(path.join(py, v, "Scripts"));
      } catch {
        // no user Python packages
      }
    }
    if (process.platform === "darwin") dirs.push("/opt/homebrew/bin", "/usr/local/bin");
    for (const d of dirs) {
      const p = path.join(d, exe);
      if (d && fs.existsSync(p)) return p;
    }
    return null;
  }

  private onPath(cmd: string): boolean {
    const exe = process.platform === "win32" ? `${cmd}.exe` : cmd;
    const dirs = (process.env.PATH ?? "").split(path.delimiter);
    if (process.platform === "darwin") dirs.push("/opt/homebrew/bin", "/usr/local/bin");
    return dirs.some((d) => d && fs.existsSync(path.join(d, exe)));
  }

  private findTailscale(): string | null {
    const exe = process.platform === "win32" ? "tailscale.exe" : "tailscale";
    const dirs = (process.env.PATH ?? "").split(path.delimiter);
    if (process.platform === "win32" && process.env.ProgramFiles) {
      dirs.push(path.join(process.env.ProgramFiles, "Tailscale"));
    }
    if (process.platform === "darwin") {
      dirs.push(
        "/Applications/Tailscale.app/Contents/MacOS",
        "/opt/homebrew/bin",
        "/usr/local/bin"
      );
    }
    for (const d of dirs) {
      const p = path.join(d, exe);
      if (d && fs.existsSync(p)) return p;
    }
    return null;
  }

  /** Updates yt-dlp (YouTube breaks old versions often); returns its output. */
  async updateYtdlp(): Promise<{ ok: boolean; output: string }> {
    const ytdlp = this.findYtdlp();
    if (!ytdlp) return { ok: false, output: "yt-dlp not found" };
    const r = /python/i.test(ytdlp)
      ? await run("python", ["-m", "pip", "install", "--user", "-U", "-q", "yt-dlp"], 180_000)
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
    let dns = "";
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
      publicUrl: s.publicUrl || null,
      message: null
    };
    if (s.tunnel === "tailscale" && !s.publicUrl) await this.startFunnel(s.guestPort);

    const ytdlp = this.findYtdlp();
    // yt-dlp needs ffmpeg; a user Python's Scripts folder may hold both
    if (ytdlp && !process.env.PATH?.split(path.delimiter).includes(path.dirname(ytdlp))) {
      process.env.PATH = `${path.dirname(ytdlp)}${path.delimiter}${process.env.PATH ?? ""}`;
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
      },
      onReady: (song) => this.spotify.add(song),
      onVote: (v) => this.spotify.vote(v.id, v.votes),
      onFile: (f) => this.rekordbox.add(f.id, f.file),
      paused: this.stored.paused ?? false,
      party: this.stored.spotify?.party ?? ""
    });
    try {
      await server.start();
      this.server = server;
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      this.error =
        e.code === "EADDRINUSE"
          ? `Port ${s.guestPort} is already in use (is the old song request server still running?)`
          : e.message;
      this.logger.warn(`not started: ${this.error}`);
      await server.stop();
      await this.stopFunnel();
      throw new Error(this.error);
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
      ffmpeg:
        this.onPath("ffmpeg") ||
        (!!ytdlp &&
          fs.existsSync(
            path.join(path.dirname(ytdlp), process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg")
          )),
      tailscale: !!this.findTailscale(),
      settings: this.stored.settings,
      autoStart: this.stored.autoStart,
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
    const byPath = new Map(
      (this.library ?? []).map((t) => [t.filePath.replace(/\\/g, "/").toLowerCase(), t.id])
    );
    return {
      ...list,
      requests: list.requests.map((r) => {
        const id = r.tag.startsWith("rb-")
          ? r.tag.slice(3)
          : r.file
            ? byPath.get(r.file.replace(/\\/g, "/").toLowerCase())
            : undefined;
        return id && this.played.has(id) ? { ...r, played: true } : r;
      })
    };
  }

  private rawList(): RequestList {
    if (this.server) return this.server.listRequests();
    try {
      const all = JSON.parse(
        fs.readFileSync(this.dataFile, "utf8")
      ) as (RequestList["requests"][number] & {
        hidden?: boolean;
        ip?: string;
        guest?: string;
        voters?: string[];
        voterIps?: string[];
      })[];
      return {
        outDir: this.stored.settings.outDir,
        requests: all
          .filter((r) => !r.hidden)
          .reverse()
          .map(({ ip: _ip, guest: _g, hidden: _hidden, voters: _voters, voterIps: _vi, ...r }) => r)
      };
    } catch {
      return { outDir: this.stored.settings.outDir, requests: [] };
    }
  }

  qr(ip: string | null): Promise<QrInfo | null> {
    return this.server ? this.server.qr(ip) : Promise.resolve(null);
  }

  /** Hides a request; its track leaves tonight's Spotify playlist unless another request still wants it. */
  hide(id: number): void {
    const server = this.server;
    if (!server) return;
    const visible = server.listRequests().requests;
    const r = visible.find((x) => x.id === id);
    server.hide(id);
    if (r?.spotify?.status !== "added") return;
    const uri = r.spotify.uri;
    const stillWanted = visible.some(
      (x) => x.id !== id && x.spotify?.status === "added" && x.spotify.uri === uri
    );
    if (!stillWanted) this.spotify.remove(uri);
  }

  // ---------- Spotify request playlist ----------

  // ---------- rekordbox request playlist (StemMixer) ----------

  rekordboxStatus(): Promise<RekordboxPlaylistStatus> {
    return this.rekordbox.status();
  }

  rekordboxConfigure(patch: Partial<RekordboxPlaylistStored>): void {
    this.rekordbox.configure(patch);
  }

  spotifyStatus(): SpotifyStatus {
    return this.spotify.status();
  }

  spotifyConfigure(patch: { clientId?: string; party?: string; enabled?: boolean }): void {
    this.spotify.configure(patch);
    // the same name heads the guest page
    if (patch.party !== undefined) this.server?.setParty(patch.party);
  }

  /** The key of the track playing now (from the library once read), or null. */
  private nowKey(): string | null {
    const { songId } = this.nowPlaying();
    if (!songId || !this.library) return null;
    return this.library.find((t) => t.id === songId)?.camelot ?? null;
  }

  /** Pause: the guest page stays up, nothing new is searched or sent. Kept across restarts. */
  setPaused(on: boolean): void {
    this.stored.paused = on;
    this.save();
    this.server?.setPaused(on);
  }

  /** Spotify login in the system browser; resolves once connected. */
  spotifyLogin(): Promise<void> {
    return this.spotify.login((url) => shell.openExternal(url));
  }

  spotifyLogout(): void {
    this.spotify.logout();
  }

  /** The DJ is looking at the request list: the overlay's unread count goes away. */
  seen(): void {
    this.overlay.clear();
  }

  retry(id: number): void {
    this.server?.retry(id);
  }

  rotateKey(): void {
    if (this.server) this.server.rotateKey();
    else {
      this.stored.partyKey = ""; // the next start makes a new one
      this.save();
    }
  }

  async openFolder(): Promise<void> {
    const dir = this.server?.outDir ?? this.stored.settings.outDir;
    fs.mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
  }
}
