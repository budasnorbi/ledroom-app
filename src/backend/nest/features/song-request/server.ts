// Party song request server, as a library LEDroom runs (Song Requests tab).
// Guest app: the request page phones open from the QR code (port `guestPort`,
// all interfaces, optionally published by a tunnel). The DJ side is not an HTTP
// app: LEDroom calls the functions returned by createSongRequestServer.

import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "child_process";
import { killTree } from "../dependencies/kill-tree";
import crypto from "crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import fs from "fs";
import type { Server } from "http";
import type { Socket } from "net";
import os from "os";
import path from "path";
import QRCode from "qrcode";
import zlib from "zlib";
import { writeFileAtomic } from "../song-analysis/data-dir";
import {
  getMeta,
  parseInput,
  searchArgs,
  SEARCH_SOURCES,
  type ParsedSong,
  type SongMeta
} from "./sources";

/** "library": picked from the DJ's own collection (catalog), nothing to download. */
export type Source = "youtube" | "soundcloud" | "spotify" | "apple" | "library";
export type RequestStatus = "queued" | "downloading" | "done" | "failed";

/** Every setting; the Song Requests tab edits them, LEDroom stores them in its user data. */
export interface SongRequestSettings {
  /** Where downloaded songs go (the folder rekordbox's Explorer points at). */
  outDir: string;
  /** Port of the guest page (all network interfaces). */
  guestPort: number;
  /** "tailscale": publish the guest page with Tailscale Funnel; "none": WiFi only. */
  tunnel: "tailscale" | "none";
  /** Tailscale Funnel's https address, set by LEDroom when the funnel is up; empty = WiFi only. */
  publicUrl: string;
  /** Laptop IP used in the WiFi QR code; empty = auto-detect. */
  guestHost: string;
  /** Rejects songs longer than this. */
  maxDurationSec: number;
  /** Songs per guest per 15 min: links and library picks together. */
  rateMax: number;
  /** Submits of any kind per guest per 15 min. */
  rateAttempts: number;
  /** New songs for the whole party per 15 min. */
  rateGlobal: number;
  /** Link previews per guest per 15 min. */
  ratePreview: number;
  /** Previews for the whole party per 15 min. */
  ratePreviewGlobal: number;
  /** Songs waiting to download. */
  maxQueued: number;
  /** Kill a single download if it hangs this long. */
  downloadTimeoutSec: number;
  /** yt-dlp executable. */
  ytdlp: string;
  /** Library picks per guest per 15 min, within rateMax. */
  rateLibrary: number;
  /** LEDroom shows new requests in an always-on-top corner card (over rekordbox in full screen). */
  alertOverlay: boolean;
}

/** One request as the DJ sees it. */
export interface SongRequest {
  id: number;
  source: Source;
  tag: string;
  url: string;
  createdAt: string;
  status: RequestStatus;
  title?: string;
  artists?: string[];
  file?: string;
  error?: string;
  skipped?: boolean;
  /** Library requests: the track's key (Camelot) and BPM. */
  key?: string | null;
  bpm?: number | null;
}

/** A new request, for LEDroom's alert. */
export interface RequestAlert {
  id: number;
  source: Source;
  title: string;
  artists: string[];
}

/** A library track as guests see it: the song only (no key, BPM or file path). */
export interface CatalogTrack {
  id: string;
  title: string;
  artist: string | null;
  /** Has artwork: GET /api/cover/<id> serves it. */
  art: boolean;
  /** Browsing (no search): the A-Z index letter of the title, "#" for digits and symbols. */
  letter?: string;
}

/** GET /api/catalog (guest) */
export interface CatalogPage {
  /** A search ordered by what follows the track playing (browsing is always A-Z by title). */
  ranked: boolean;
  total: number;
  tracks: CatalogTrack[];
}

/** The DJ's library, provided by LEDroom (the server stays free of rekordbox). */
export interface SongCatalog {
  search(q: string, offset: number, limit: number): Promise<CatalogPage>;
  /** The track a guest requests; null when it is not in the library. */
  get(id: string): Promise<{
    title: string;
    artist: string | null;
    key: string | null;
    bpm: number | null;
    file: string;
    /** Played tonight already: guests can't request it. */
    played: boolean;
  } | null>;
  /** The artwork file of a library track, or null. */
  cover?(id: string): Promise<string | null>;
  /**
   * The library track a pasted link is (its id), when sure: then the link becomes a library pick
   * instead of a download. `artists` is the uploader for YouTube / SoundCloud.
   */
  match?(song: {
    source: Source;
    title: string;
    artists: string[];
    durationSec: number | null;
  }): Promise<string | null>;
}

export interface RequestList {
  outDir: string;
  requests: SongRequest[];
}

export interface QrInfo {
  url: string;
  /** What the QR code encodes: url plus the party key (?k=). */
  link: string;
  svg: string;
  isPublic: boolean;
  selectedIp: string | null;
  options: { label: string; ip: string | null }[];
}

export interface SongRequestServer {
  /** Listens on the guest port and starts the download queue; rejects e.g. when the port is taken. */
  start(): Promise<void>;
  /** Closes the guest page; a running download goes back to the queue. */
  stop(): Promise<void>;
  listRequests(): RequestList;
  hide(id: number): void;
  retry(id: number): void;
  /** Paused: the guest page stays up but searches and sends get 423 "Requests are paused". */
  setPaused(on: boolean): void;
  isPaused(): boolean;
  /** New QR key: old QR codes, links and guest cookies stop working. */
  rotateKey(): void;
  /** QR code for the public address, or for one WiFi address (`ip`). */
  qr(ip: string | null): Promise<QrInfo>;
  lanUrl(): string;
  readonly outDir: string;
}

export interface SongRequestServerOptions {
  /** Missing fields take DEFAULT_SETTINGS. */
  settings: Partial<SongRequestSettings>;
  /** Secret key inside the QR code ('' = make one, reported via onPartyKey). */
  partyKey: string;
  /** Persist a new key. */
  onPartyKey: (key: string) => void;
  /** JSON file the request list is kept in. */
  dataFile: string;
  /** Built guest page (song-request/web/dist). */
  webDist: string;
  log?: (msg: string) => void;
  /** Lets guests browse and request from the DJ's library; without it /api/catalog is 404. */
  catalog?: SongCatalog;
  /** Called on every new request. */
  onRequest?: (alert: RequestAlert) => void;
  /** Start paused. */
  paused?: boolean;
}

/** A request as kept on disk: plus who asked (limits) and fields older versions wrote. */
type StoredRequest = SongRequest & {
  ip?: string;
  guest?: string;
  durationSec?: number | null;
  hidden?: boolean;
  videoId?: string;
  voters?: unknown;
  voterIps?: unknown;
};

const SOURCE_NAMES: Record<string, string> = {
  youtube: "YouTube",
  soundcloud: "SoundCloud",
  spotify: "Spotify",
  apple: "Apple Music"
};
const RATE_WINDOW_MS = 15 * 60 * 1000;
const NIGHT_MS = 12 * 3600 * 1000; // a library song can be asked for once per night
const COOKIE = "party_key";
const DEVICE_COOKIE = "party_dev";
const IP_CAP = 40; // accepted requests per IP per window, across all phones behind it
const DEVICE_IDS_PER_IP = 40; // new device IDs per IP per window (a carrier IP may be many phones)
const AUDIO_EXT = /\.(m4a|mp3|aac|wav|flac|aiff?|ogg|opus|webm)$/i;
// yt-dlp's work files: "<name> [tag].m4a.part", "<name> [tag].temp.m4a" (ffmpeg), "*.ytdl"
const WORK_FILE = /\]\.(temp\.|f\d+\.)|\.(part|ytdl)$|\.part-Frag/i;

// Exactly the screen's height, nothing to scroll; the guest page's solid color and font.
const lockedPage = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#140d1c"><title>Song requests</title>
<style>html,body{margin:0;height:100%;overflow:hidden;background:#140d1c}
body{box-sizing:border-box;display:flex;align-items:center;justify-content:center;text-align:center;
padding:24px 48px;color:#fff;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,sans-serif;
-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent}
h1{font-size:56px;margin:0 0 12px}p{margin:0 auto;max-width:18rem;font-size:17px;line-height:1.4;color:rgb(255 255 255/.75)}</style>
</head><body><div><h1>🔒</h1><p>Scan the QR code at the party to request a song.</p></div></body></html>`;

/** Defaults of every setting. */
export const DEFAULT_SETTINGS: SongRequestSettings = {
  // saved settings keep their own folder; this is only for a first run (a PC may have no D: drive)
  outDir: path.join(os.homedir(), "Music", "PartyRequests"),
  guestPort: 3000,
  tunnel: "tailscale",
  publicUrl: "",
  guestHost: "",
  maxDurationSec: 600,
  rateMax: 1,
  rateAttempts: 15,
  rateGlobal: 40,
  ratePreview: 40,
  ratePreviewGlobal: 200,
  maxQueued: 20,
  downloadTimeoutSec: 300,
  ytdlp: "yt-dlp",
  rateLibrary: 1,
  alertOverlay: true
};

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function newPartyKey(): string {
  return crypto.randomBytes(12).toString("base64url");
}

function readCookie(req: Request, name: string): string | null {
  const m = (req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null; // malformed (e.g. a lone "%"): treated as no cookie, not a 500
  }
}

/** A folder setting with a leading "~" pointing at the home folder. */
export function expandHome(dir: string): string {
  return String(dir).replace(/^~(?=$|[/\\])/, os.homedir());
}

function prune(list: number[], now: number, windowMs: number): number[] {
  return list.filter((t) => now - t < windowMs);
}

// Literal text inside a yt-dlp output template or --parse-metadata argument.
function ytdlpLiteral(text: string): string {
  return String(text).replace(/%/g, "%%");
}

// Safe Windows file name part (yt-dlp only sanitizes %(fields)s, not literal text in the template).
function safeFileName(text: string): string {
  const s = String(text)
    // eslint-disable-next-line no-control-regex -- control characters are invalid in file names
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/, "");
  return s || "song";
}

function titleFromFile(file: string): string {
  return path.basename(file).replace(/ \[[A-Za-z0-9_-]+\]\.[^.]+$/, "");
}

/** Network adapters of virtual machines by MAC: Hyper-V and WSL, VirtualBox, VMware, Docker. */
const VIRTUAL_MAC = /^(00:15:5d|0a:00:27|00:50:56|02:42)/i;

/** This computer's addresses, the one guests most likely reach first: it goes into the QR code. */
export function lanIps(interfaces = os.networkInterfaces()): string[] {
  // Normal WiFi/LAN ranges, then VPN ones (e.g. Tailscale 100.x). WSL's adapter has a LAN address
  // too, which only this computer reaches.
  const rank = (a: os.NetworkInterfaceInfo): number =>
    VIRTUAL_MAC.test(a.mac)
      ? 2
      : /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)
        ? 0
        : 1;
  return Object.values(interfaces)
    .flatMap((list) => list ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal)
    .sort((a, b) => rank(a) - rank(b))
    .map((a) => a.address);
}

export function createSongRequestServer(o: SongRequestServerOptions): SongRequestServer {
  const s: SongRequestSettings = { ...DEFAULT_SETTINGS, ...o.settings };
  const log = o.log || ((m: string) => console.log(m));
  const OUT_DIR = expandHome(s.outDir);
  const PUBLIC_URL =
    String(s.publicUrl || "")
      .trim()
      .replace(/\/+$/, "") || null;
  const MAX_DURATION_SEC = Number(s.maxDurationSec);
  const maxMinutes = Math.round(MAX_DURATION_SEC / 6) / 10; // 500 s: 8.3
  // A hung download (stalled network, yt-dlp waiting) would otherwise freeze the serial queue forever.
  const DOWNLOAD_TIMEOUT_MS = Number(s.downloadTimeoutSec) * 1000;
  const RATE = {
    max: Number(s.rateMax), // songs per guest per window, links and library picks together
    maxAttempts: Number(s.rateAttempts), // any submit per guest per window
    globalMax: Number(s.rateGlobal), // new songs for the whole party per window
    previewMax: Number(s.ratePreview), // previews per guest per window
    previewGlobalMax: Number(s.ratePreviewGlobal), // previews for the whole party
    library: Number(s.rateLibrary) // library picks per guest per window, within max
  };
  const onRequest = o.onRequest || (() => undefined);

  const MAX_QUEUED = Number(s.maxQueued);
  const GUEST_PORT = Number(s.guestPort);
  const GUEST_HOST = s.guestHost || null;
  const webDist = o.webDist;

  let partyKey = String(o.partyKey || "").trim();
  if (!partyKey) {
    partyKey = newPartyKey();
    o.onPartyKey(partyKey);
  }
  function keyOk(k: unknown): boolean {
    const a = Buffer.from(String(k || ""));
    const b = Buffer.from(partyKey);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  // ---------- state ----------

  let requests: StoredRequest[] = [];
  const interrupted: string[] = []; // tags of downloads a crash cut off: their files may be half
  try {
    requests = JSON.parse(fs.readFileSync(o.dataFile, "utf8"));
    for (const r of requests) {
      // Anything interrupted by a crash/restart goes back to the queue.
      if (r.status === "downloading") {
        r.status = "queued";
        interrupted.push(r.tag);
      }
      // Older versions only knew YouTube and stored the video ID as `videoId`.
      if (!r.tag && r.videoId) Object.assign(r, { source: "youtube", tag: r.videoId });
    }
  } catch {
    /* first run */
  }
  let nextId = requests.reduce((m, r) => Math.max(m, r.id), 0) + 1;

  // Guests' IPs and device IDs are only needed during the night (limits): requests older
  // than that keep the song, not who asked.
  function scrubOld(): boolean {
    const now = Date.now();
    let changed = false;
    for (const r of requests) {
      if (now - Date.parse(r.createdAt) < NIGHT_MS) continue;
      // voters / voterIps: left in lists saved before votes were removed
      if (
        r.ip !== undefined ||
        r.guest !== undefined ||
        r.voters !== undefined ||
        r.voterIps !== undefined
      ) {
        delete r.ip;
        delete r.guest;
        delete r.voters;
        delete r.voterIps;
        changed = true;
      }
    }
    return changed;
  }
  if (scrubOld()) save();

  let paused = !!o.paused;

  // Synchronous: async writes can finish out of order (an older list overwriting a newer one),
  // and a restart must find the stopped instance's last state on disk. The file is small.
  function save(): void {
    try {
      fs.mkdirSync(path.dirname(o.dataFile), { recursive: true });
      writeFileAtomic(o.dataFile, JSON.stringify(requests, null, 2));
    } catch (e) {
      log(`[warn] request list not saved: ${errorText(e)}`);
    }
  }

  /** Files are saved as "<title> [<tag>].<ext>" (see sources.ts), so the tag identifies a song. */
  function findExistingFile(tag: string): string | null {
    try {
      const hit = fs
        .readdirSync(OUT_DIR)
        .find((f) => f.includes(`[${tag}].`) && AUDIO_EXT.test(f) && !WORK_FILE.test(f));
      return hit ? path.join(OUT_DIR, hit) : null;
    } catch {
      return null;
    }
  }

  /** yt-dlp arguments for one request. */
  function downloadArgs(job: StoredRequest): string[] {
    const common = [
      "--no-simulate",
      "-f",
      "bestaudio[ext=m4a]/bestaudio",
      "-x",
      "--audio-format",
      "m4a",
      "--embed-metadata",
      "--max-filesize",
      "40M",
      "--socket-timeout",
      "30",
      "--windows-filenames",
      // --print alone silences why a song was skipped (too long, too large)
      "--no-quiet",
      "--no-progress",
      "--print",
      "before_dl:TITLE %(title)s",
      "--print",
      "after_move:FILE %(filepath)s"
    ];

    if (SEARCH_SOURCES.has(job.source)) {
      // Spotify / Apple Music: search YouTube, extended mix first, else the radio edit (sources.ts).
      const artist = (job.artists || []).join(", ");
      const { name, args } = searchArgs({ ...job, title: job.title || "" }, MAX_DURATION_SEC);
      // Tag the file with the original title/artist instead of the YouTube video's.
      // --parse-metadata FROM:TO, FROM = "#<literal>" (template, colons escaped), TO = regex.
      const setMeta = (field: string, value: string): string[] => [
        "--parse-metadata",
        `#${ytdlpLiteral(value).replace(/:/g, "\\:")}:#(?P<${field}>.+)`
      ];
      return [
        ...common,
        ...setMeta("title", job.title || ""),
        ...(artist ? setMeta("artist", artist) : []),
        "-o",
        path.join(OUT_DIR, `${ytdlpLiteral(safeFileName(name))} [${job.tag}].%(ext)s`),
        ...args
      ];
    }

    return [
      ...common,
      "--no-playlist",
      "--match-filter",
      `duration<${MAX_DURATION_SEC}`,
      "-o",
      path.join(OUT_DIR, `%(title).80s [${job.tag}].%(ext)s`),
      job.source === "youtube" ? `https://www.youtube.com/watch?v=${job.tag}` : job.url
    ];
  }

  // ---------- download worker ----------

  let busy = false;
  let stopped = false;
  let over = false; // stop() is done: the list and the files are the next instance's
  let currentProc: ChildProcess | null = null;
  let cleanup: Promise<void> = Promise.resolve(); // removal of an unfinished download's files

  // Files an unfinished download left (killed, timed out, failed): the half-written song and
  // yt-dlp's work files. A file that is only half converted would otherwise count as
  // "already downloaded" later. Retried briefly: ffmpeg may still hold a file while it dies.
  async function removeUnfinished(tag: string): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt++) {
      let left: string[];
      try {
        left = fs.readdirSync(OUT_DIR).filter((f) => f.includes(`[${tag}].`));
      } catch {
        return;
      }
      let open = false;
      for (const f of left) {
        try {
          fs.unlinkSync(path.join(OUT_DIR, f));
        } catch {
          open = true; // next attempt
        }
      }
      if (!open) return;
      await new Promise((r) => setTimeout(r, 250));
    }
    log(`[warn] could not remove the unfinished download of ${tag} from ${OUT_DIR}`);
  }

  function processQueue(): void {
    if (busy || stopped) return;
    const job = requests.find((r) => r.status === "queued" && !r.hidden);
    if (!job) return;

    // The file may have appeared since the request was queued (e.g. restart after a crash).
    const existing = findExistingFile(job.tag);
    if (existing) {
      Object.assign(job, {
        status: "done",
        file: existing,
        title: job.title || titleFromFile(existing),
        skipped: true
      });
      log(`[skip] #${job.id} already downloaded: ${existing}`);
      save();
      return processQueue();
    }

    busy = true;
    job.status = "downloading";
    save();

    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(s.ytdlp || "yt-dlp", downloadArgs(job), {
        windowsHide: true,
        // own process group on macOS/Linux, so killTree reaches ffmpeg too
        detached: process.platform !== "win32",
        env: { ...process.env, PYTHONIOENCODING: "utf-8" }
      });
    } catch (e) {
      // a damaged or wrong file is thrown, not reported as an "error" event
      job.status = "failed";
      job.error = `yt-dlp can't run, install it again (${errorText(e)})`;
      log(`[failed] #${job.id} ${job.error}`);
      save();
      busy = false;
      return processQueue();
    }
    currentProc = proc;
    // Decode as a stream: joining raw chunks breaks accented characters split across two chunks.
    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    const killTimer = setTimeout(() => {
      killTree(proc);
      finish("download timed out");
    }, DOWNLOAD_TIMEOUT_MS);
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d: string) => {
      stdout += d;
      const t = stdout.match(/^TITLE (.+)$/m);
      if (t && !job.title && !over) {
        job.title = t[1].trim();
        save();
      }
    });
    proc.stderr.on("data", (d: string) => (stderr += d));

    let finished = false;
    const finish = (err: string | null): void => {
      if (finished || over) return;
      finished = true;
      clearTimeout(killTimer);
      currentProc = null;
      const f = stdout.match(/^FILE (.+)$/m);
      if (stopped && !f) {
        job.status = "queued"; // server stopped mid-download: try again on the next start
      } else if (!err && f) {
        job.status = "done";
        job.file = f[1].trim();
      } else {
        job.status = "failed";
        const all = stdout + stderr;
        if (err) job.error = err;
        else if (SEARCH_SOURCES.has(job.source) && !/ERROR/.test(stderr))
          job.error = "no matching song found on YouTube";
        else if (/does not pass filter/i.test(all)) job.error = `longer than ${maxMinutes} min`;
        else if (/larger than max/i.test(all)) job.error = "file too large";
        else
          job.error =
            stderr
              .split(/\r?\n/)
              .filter((l) => /ERROR/.test(l))
              .pop() || "download failed";
      }
      log(`[${job.status}] #${job.id} ${job.title || job.url}${job.error ? ` ${job.error}` : ""}`);
      save();
      const next = (): void => {
        busy = false;
        processQueue();
      };
      if (job.status === "done") return next();
      // the next download waits until the files of this one are gone (a retry of the same song
      // would otherwise lose its fresh files to the cleanup)
      cleanup = removeUnfinished(job.tag).then(next);
    };

    proc.on("error", (e: NodeJS.ErrnoException) =>
      finish(
        e.code === "ENOENT" ? "yt-dlp not found (install it, see the Song Requests tab)" : e.message
      )
    );
    proc.on("close", () => finish(null));
  }

  // ---------- guest app ----------

  const guest = express();
  guest.set("trust proxy", false);
  guest.disable("x-powered-by");
  guest.use(express.json({ limit: "4kb" }));

  function socketIp(req: Request): string {
    return (req.socket.remoteAddress || "unknown").replace(/^::ffff:/, "");
  }

  // The HTTPS tunnel (Tailscale Funnel / Cloudflare Tunnel) runs on this laptop and connects from
  // 127.0.0.1, so only then are its forwarded headers trusted. Guests on the WiFi connect directly.
  function viaTunnel(req: Request): boolean {
    const ip = socketIp(req);
    return ip === "127.0.0.1" || ip === "::1";
  }

  let warnedNoForwardedIp = false;
  function clientIp(req: Request): string {
    if (!viaTunnel(req)) return socketIp(req);
    // Cloudflare sets this itself; Tailscale Funnel passes a guest's own copy through unchanged
    const cf = s.tunnel === "tailscale" ? undefined : req.headers["cf-connecting-ip"];
    if (cf) return String(cf).trim();
    // Proxies append the address they saw, so the last entry is the one the tunnel added.
    const xff = String(req.headers["x-forwarded-for"] || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
    if (!warnedNoForwardedIp) {
      warnedNoForwardedIp = true;
      log("[warn] tunnel sends no client IP header: per-guest rate limits are shared by everyone");
    }
    return socketIp(req);
  }

  // Device IDs are signed by this server ("<id>.<mac>"), so a guest can't make up IDs to
  // dodge limits; a new ID comes only from the server, and only DEVICE_IDS_PER_IP per IP
  // per window (clearing cookies in a loop stops there, a carrier IP with many phones still works).
  // keyed by the QR key: survives a server restart (settings saved) and ends with a new QR key
  const deviceMac = (id: string): string =>
    crypto.createHmac("sha256", partyKey).update(id).digest("base64url").slice(0, 16);
  const issuedIds = new Map<string, number[]>(); // ip -> timestamps of device IDs handed out

  function deviceOf(req: Request): string | null {
    const m = /^([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{16})$/.exec(
      readCookie(req, DEVICE_COOKIE) || ""
    );
    if (!m) return null;
    const a = Buffer.from(m[2]);
    const b = Buffer.from(deviceMac(m[1]));
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? m[1] : null;
  }

  /** A new signed device ID for this IP, or null when it got too many lately. */
  function newDeviceId(req: Request): string | null {
    const ip = clientIp(req);
    const now = Date.now();
    const list = prune(issuedIds.get(ip) || [], now, RATE_WINDOW_MS);
    if (list.length >= DEVICE_IDS_PER_IP) return null;
    list.push(now);
    issuedIds.set(ip, list);
    const id = crypto.randomBytes(12).toString("base64url");
    return `${id}.${deviceMac(id)}`;
  }

  /**
   * Who a guest is for limits: the phone's device cookie, else (no cookie yet, cookies
   * blocked) the IP. Clearing cookies gets a guest a new ID, so ipCapped() still bounds one network.
   */
  function guestId(req: Request): string {
    const d = deviceOf(req);
    return d ? `d:${d}` : `ip:${clientIp(req)}`;
  }

  /** Requests from one IP per window, whatever the cookies say (a carrier IP is many phones: generous). */
  function ipCapped(ip: string, now: number): boolean {
    return (
      requests.filter(
        (r) => r.ip === ip && !r.skipped && now - Date.parse(r.createdAt) < RATE_WINDOW_MS
      ).length >= IP_CAP
    );
  }
  const ipCappedError = {
    error: "Lots of requests from your network right now, try again in a few minutes."
  };

  // Gate: the QR code links to /?k=<key>. First visit stores the key in a cookie and redirects to a
  // clean URL (so screenshots of the page don't leak it). No valid key => locked page / 403.
  guest.use((req, res, next) => {
    const https = viaTunnel(req) && req.headers["x-forwarded-proto"] === "https";
    const cookieAttrs = `Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${https ? "; Secure" : ""}`;
    // The phone's own ID (limits): many phones on mobile data share one carrier IP.
    const deviceCookie = (): string[] => {
      if (deviceOf(req)) return [];
      const id = newDeviceId(req);
      return id ? [`${DEVICE_COOKIE}=${id}; ${cookieAttrs}`] : [];
    };
    if (req.query.k !== undefined) {
      if (!keyOk(req.query.k)) return res.status(403).send(lockedPage);
      res.setHeader("Set-Cookie", [
        `${COOKIE}=${encodeURIComponent(partyKey)}; ${cookieAttrs}`,
        ...deviceCookie()
      ]);
      return res.redirect(302, "/");
    }
    if (keyOk(readCookie(req, COOKIE))) {
      const dev = deviceCookie();
      if (dev.length) res.setHeader("Set-Cookie", dev);
      return next();
    }
    if (req.path.startsWith("/api/")) {
      return res.status(403).json({ error: "Scan the QR code at the party to request a song." });
    }
    return res.status(403).send(lockedPage);
  });

  // Built bundles have a content hash in their name, so they never change: phones keep them for
  // good, and get the JS gzipped (~400 kB -> ~130 kB; the first load is over mobile data + Funnel).
  const FOREVER = "public, max-age=31536000, immutable";
  const gzipped = new Map<string, Buffer>();
  guest.get("/assets/:file", (req, res, next) => {
    const name = path.basename(String(req.params.file)); // no ../ out of the folder
    const type = name.endsWith(".js")
      ? "text/javascript"
      : name.endsWith(".css")
        ? "text/css"
        : null;
    if (!type || !req.acceptsEncodings("gzip")) return next();
    const file = path.join(webDist, "assets", name);
    let gz = gzipped.get(file);
    if (!gz) {
      if (!fs.existsSync(file)) return next();
      gz = zlib.gzipSync(fs.readFileSync(file));
      gzipped.set(file, gz);
    }
    res.set({
      "Content-Type": `${type}; charset=utf-8`,
      "Content-Encoding": "gzip",
      "Cache-Control": FOREVER,
      Vary: "Accept-Encoding"
    });
    res.send(gz);
  });
  guest.use(
    express.static(webDist, {
      index: "index.html",
      setHeaders: (res, file) => {
        if (path.basename(path.dirname(file)) === "assets") res.setHeader("Cache-Control", FOREVER);
      }
    })
  );

  // Whether requests are paused (the page shows a notice instead of the box), and the per-guest limit.
  guest.get("/api/info", (_req, res) =>
    res.json({ paused, perGuest: RATE.max, windowMin: RATE_WINDOW_MS / 60000 })
  );

  // Paused by the DJ: the page stays up, nothing new is searched or sent.
  const pausedError = { error: "Requests are paused right now.", paused: true };
  guest.use(["/api/request", "/api/preview", "/api/catalog"], (_req, res, next) =>
    paused ? res.status(423).json(pausedError) : next()
  );

  const hits = new Map<string, number[]>(); // guest -> timestamps of attempts
  let globalHits: number[] = []; // timestamps of all accepted requests
  const previewHits = new Map<string, number[]>(); // guest -> timestamps of previews
  let previewGlobalHits: number[] = []; // timestamps of all previews
  const catalogHits = new Map<string, number[]>(); // guest -> timestamps of catalog searches

  // Guests whose last attempt left the window: forget them, so the maps don't grow all night.
  function pruneMaps(): void {
    const now = Date.now();
    for (const map of [hits, previewHits, catalogHits, issuedIds]) {
      for (const [ip, list] of map) {
        const kept = prune(list, now, RATE_WINDOW_MS);
        if (kept.length) map.set(ip, kept);
        else map.delete(ip);
      }
    }
  }
  const pruneTimer = setInterval(() => {
    pruneMaps();
    if (scrubOld()) save();
  }, RATE_WINDOW_MS);
  pruneTimer.unref();

  /** The request a link counts as a repeat of: one on the list, a done one for this night only. */
  function activeRequest(tag: string): StoredRequest | undefined {
    return requests.find(
      (r) =>
        r.tag === tag &&
        !r.hidden &&
        r.status !== "failed" &&
        (r.status !== "done" || Date.now() - Date.parse(r.createdAt) < NIGHT_MS)
    );
  }

  // Preview (title + thumbnail) before sending, via oEmbed / Spotify embed data / iTunes lookup. Cached, no download.
  guest.get("/api/preview", async (req, res) => {
    // Each preview can trigger an outbound lookup, so cap it like requests: a guest with the key can't
    // loop it to hammer YouTube/Spotify/etc from this laptop's IP.
    const who = guestId(req);
    const now = Date.now();
    const mine = prune(previewHits.get(who) || [], now, RATE_WINDOW_MS);
    mine.push(now);
    previewHits.set(who, mine);
    previewGlobalHits = prune(previewGlobalHits, now, RATE_WINDOW_MS);
    if (mine.length > RATE.previewMax || previewGlobalHits.length >= RATE.previewGlobalMax) {
      return res.status(429).json({ error: "Slow down a moment, then try again." });
    }
    previewGlobalHits.push(now);

    const song = await parseInput(req.query.url);
    if ("error" in song) return res.status(400).json({ error: song.error });
    const meta = await getMeta(song);
    if (meta.notFound)
      return res.status(404).json({ error: "Can't find that song. Is it private or deleted?" });
    return res.json({
      source: song.source,
      url: song.url,
      tag: song.tag,
      title: meta.title || null,
      author: meta.author || null,
      thumb: meta.thumb || null,
      tooLong: !!(meta.durationSec && meta.durationSec >= MAX_DURATION_SEC),
      alreadyRequested: !!activeRequest(song.tag)
    });
  });

  const restartedError = { error: "Try again in a moment." };

  guest.post("/api/request", async (req, res) => {
    const ip = clientIp(req);
    const who = guestId(req);
    const now = Date.now();

    // Per-guest limits: every attempt counts toward maxAttempts (stops link spamming / guessing),
    // accepted new songs count toward max.
    const attempts = prune(hits.get(who) || [], now, RATE_WINDOW_MS);
    attempts.push(now);
    hits.set(who, attempts);
    if (attempts.length > RATE.maxAttempts) {
      return res.status(429).json({ error: "Slow down! Too many tries, wait a few minutes." });
    }
    // Library songs cost no download: they have their own limit (rateLibrary).
    if (req.body && req.body.trackId !== undefined) {
      return requestFromLibrary(res, String(req.body.trackId).slice(0, 40), ip, who, now);
    }
    if (ipCapped(ip, now)) return res.status(429).json(ipCappedError);

    // The songs-per-guest limit comes after the duplicate checks: a guest whose answer got lost
    // sends the same song again and must hear that it is on the list.
    const song = await parseInput(req.body && req.body.url);
    if ("error" in song) return res.status(400).json({ error: song.error });

    // Skip songs already requested (queued / downloading / done).
    const dup = activeRequest(song.tag);
    if (dup) {
      const msg = dup.status === "done" ? "The DJ already has this one!" : "Already on the list!";
      return res.json({ ok: true, duplicate: true, message: msg });
    }

    // Spotify / Apple Music songs are looked up on YouTube by title + artist, so those are needed up front.
    let meta: SongMeta = {};
    const searched = SEARCH_SOURCES.has(song.source);
    if (searched) {
      const name = SOURCE_NAMES[song.source];
      meta = await getMeta(song);
      if (meta.notFound) return res.status(404).json({ error: `Can't find that song on ${name}.` });
      if (!meta.title)
        return res.status(503).json({ error: `Couldn't reach ${name}, try again in a moment.` });
      if (meta.durationSec && meta.durationSec >= MAX_DURATION_SEC) {
        return res.status(400).json({ error: `That song is longer than ${maxMinutes} minutes.` });
      }
    }

    // A song the DJ already has: a library pick instead of a download (played tonight applies).
    const owned = await ownedTrack(song, meta);
    if (owned) return requestFromLibrary(res, owned, ip, who, now);
    // stopped during the awaits: the list belongs to the server started after this one
    if (stopped) return res.status(503).json(restartedError);
    // checked again: the same link sent twice quickly passed the first check during the awaits
    if (activeRequest(song.tag))
      return res.json({ ok: true, duplicate: true, message: "Already on the list!" });
    if (ipCapped(ip, now)) return res.status(429).json(ipCappedError);
    if (guestRequests(who, now).length >= RATE.max) return res.status(429).json(guestCappedError());

    // Party-wide limits (protect bandwidth / disk even if many guests spam at once).
    globalHits = prune(globalHits, now, RATE_WINDOW_MS);
    if (globalHits.length >= RATE.globalMax) {
      return res
        .status(429)
        .json({ error: "The DJ is swamped right now, try again in a few minutes." });
    }
    if (requests.filter((r) => r.status === "queued" && !r.hidden).length >= MAX_QUEUED) {
      return res
        .status(503)
        .json({ error: "The request queue is full, try again in a few minutes." });
    }
    globalHits.push(now);

    const r: StoredRequest = {
      id: nextId++,
      source: song.source,
      tag: song.tag,
      url: song.url,
      ...(searched
        ? { title: meta.title, artists: meta.artists, durationSec: meta.durationSec }
        : {}),
      ip,
      guest: who,
      createdAt: new Date().toISOString(),
      status: "queued"
    };

    // Skip the download if the file is already in the folder (e.g. from an earlier run); not one
    // still being made: the DJ removed that request, its download goes on.
    const making = requests.some((x) => x.tag === song.tag && x.status === "downloading");
    const existing = making ? null : findExistingFile(song.tag);
    if (existing) {
      r.status = "done";
      r.file = existing;
      r.title = r.title || titleFromFile(existing);
      r.skipped = true;
    }
    // A previously failed request for the same song gets replaced by the new one.
    requests = requests.filter((x) => !(x.tag === song.tag && x.status === "failed"));
    requests.push(r);
    save();
    log(`[request] #${r.id} ${r.url}${r.skipped ? " (already downloaded)" : ""}`);
    onRequest({ id: r.id, source: r.source, title: r.title || r.url, artists: r.artists || [] });
    processQueue();
    return res.json({
      ok: true,
      message: r.skipped ? "The DJ already has this one!" : "Got it! The DJ has your song."
    });
  });

  // ---------- the DJ's library (catalog) ----------

  const catalog = o.catalog || null;
  const CATALOG_MAX = 300; // searches per guest per window (the page searches as the guest types)
  const CATALOG_MIN_CHARS = 2; // a search starts at 2 characters ("U2")

  guest.get("/api/catalog", async (req, res) => {
    if (!catalog) return res.status(404).json({ error: "The DJ has not shared a library." });
    const who = guestId(req);
    const now = Date.now();
    const mine = prune(catalogHits.get(who) || [], now, RATE_WINDOW_MS);
    mine.push(now);
    catalogHits.set(who, mine);
    if (mine.length > CATALOG_MAX)
      return res.status(429).json({ error: "Slow down a moment, then try again." });
    // same minimum as the guest page (MIN_SEARCH_CHARS): shorter = the default list
    let q = String(req.query.q || "")
      .trim()
      .slice(0, 100);
    if (q.length < CATALOG_MIN_CHARS) q = "";
    const offset = Math.max(0, Math.min(100000, Number(req.query.offset) || 0));
    // browsing loads the whole A-Z list at once (the A-Z index jumps anywhere); a search pages
    const limit = Math.max(1, Math.min(q ? 50 : 20000, Number(req.query.limit) || 30));
    try {
      return res.json(await catalog.search(q, offset, limit));
    } catch (e) {
      log(`[warn] catalog search failed: ${errorText(e)}`);
      return res.status(503).json({ error: "The DJ's library is not available right now." });
    }
  });

  // Artwork of a library track (the guest page's list and background); only files the library names.
  guest.get("/api/cover/:id", async (req, res) => {
    const file = catalog?.cover
      ? await catalog.cover(String(req.params.id)).catch(() => null)
      : null;
    if (!file) return void res.status(404).end();
    res.sendFile(file, { maxAge: "1d", dotfiles: "allow" }, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  });

  // last: without it express answers with a stack trace, which shows the laptop's file paths
  // (also to someone without the QR key)
  guest.use(
    (err: Error & { status?: number }, _req: Request, res: Response, next: NextFunction) => {
      if (res.headersSent) return next(err);
      if (!err.status) log(`[warn] request failed: ${errorText(err)}`);
      res.status(err.status ?? 500).json({ error: "That didn't work, try again." });
    }
  );

  /** A guest's songs this window, links and library picks together (skipped and failed ones give the slot back). */
  function guestRequests(who: string, now: number): StoredRequest[] {
    return requests.filter(
      (r) =>
        guestOf(r) === who &&
        !r.skipped &&
        r.status !== "failed" &&
        now - Date.parse(r.createdAt) < RATE_WINDOW_MS
    );
  }
  const songs = (n: number) => (n === 1 ? "1 song" : `${n} songs`);
  const perWindow = `per guest every ${RATE_WINDOW_MS / 60000} minutes`;
  const guestCappedError = () => ({
    error: `You already requested ${RATE.max === 1 ? "a song" : `${RATE.max} songs`}. It's ${songs(RATE.max)} ${perWindow}, give the others a chance!`
  });

  /** The guest a request came from (older requests only know the IP). */
  function guestOf(r: StoredRequest): string {
    return r.guest || `ip:${r.ip}`;
  }

  /**
   * The library track a pasted link is, when LEDroom is sure (title, artist and length match), so
   * it becomes a library pick instead of a download. Null without a catalog or on any doubt.
   */
  async function ownedTrack(song: ParsedSong, meta: SongMeta): Promise<string | null> {
    if (!catalog || !catalog.match) return null;
    try {
      const m = meta.title ? meta : await getMeta(song);
      if (!m || !m.title) return null;
      return await catalog.match({
        source: song.source,
        title: m.title,
        artists: m.artists && m.artists.length ? m.artists : m.author ? [m.author] : [],
        durationSec: m.durationSec || null
      });
    } catch (e) {
      log(`[warn] library match failed: ${errorText(e)}`);
      return null;
    }
  }

  // A song from the DJ's own collection: nothing to download, it goes on the list as done.
  async function requestFromLibrary(
    res: Response,
    id: string,
    ip: string,
    who: string,
    now: number
  ) {
    if (!catalog) return res.status(404).json({ error: "The DJ has not shared a library." });
    let track: Awaited<ReturnType<SongCatalog["get"]>>;
    try {
      track = await catalog.get(id);
    } catch (e) {
      log(`[warn] catalog lookup failed: ${errorText(e)}`);
      return res.status(503).json({ error: "The DJ's library is not available right now." });
    }
    if (stopped) return res.status(503).json(restartedError);
    if (!track) return res.status(404).json({ error: "That song isn't in the DJ's library." });
    if (track.played)
      return res.status(409).json({ error: "The DJ already played that one tonight!" });
    const tag = `rb-${id}`;

    // Asked for already tonight (the list is kept across parties; a hidden request is done with).
    if (
      requests.some((r) => r.tag === tag && !r.hidden && now - Date.parse(r.createdAt) < NIGHT_MS)
    ) {
      return res.json({ ok: true, duplicate: true, message: "Already on the list!" });
    }

    const mine = guestRequests(who, now);
    if (mine.length >= RATE.max) return res.status(429).json(guestCappedError());
    if (mine.filter((r) => r.source === "library").length >= RATE.library) {
      return res.status(429).json({
        error: `You already picked ${songs(RATE.library)} from the library. It's ${songs(RATE.library)} ${perWindow}, give the others a chance!`
      });
    }
    if (ipCapped(ip, now)) return res.status(429).json(ipCappedError);
    globalHits = prune(globalHits, now, RATE_WINDOW_MS);
    if (globalHits.length >= RATE.globalMax) {
      return res
        .status(429)
        .json({ error: "The DJ is swamped right now, try again in a few minutes." });
    }
    globalHits.push(now);
    const r: StoredRequest = {
      id: nextId++,
      source: "library",
      tag,
      url: "",
      title: track.title,
      artists: track.artist ? [track.artist] : [],
      key: track.key,
      bpm: track.bpm,
      file: track.file,
      ip,
      guest: who,
      createdAt: new Date().toISOString(),
      status: "done"
    };
    requests.push(r);
    save();
    log(
      `[request] #${r.id} from the library: ${track.artist ? `${track.artist} - ` : ""}${track.title}`
    );
    onRequest({ id: r.id, source: r.source, title: track.title, artists: r.artists || [] });
    return res.json({ ok: true, message: "Got it! The DJ has your song." });
  }

  // ---------- DJ functions (called by LEDroom) ----------

  function lanUrl(ip?: string | null): string {
    return `http://${ip || GUEST_HOST || lanIps()[0] || "localhost"}:${GUEST_PORT}`;
  }

  /** Requests the DJ has not hidden, newest first (the guest IP stays private). */
  function listRequests(): RequestList {
    return {
      outDir: OUT_DIR,
      requests: requests
        .filter((r) => !r.hidden)
        .slice()
        .reverse()
        .map(({ ip, guest, hidden, durationSec, videoId, voters, voterIps, ...r }) => r)
    };
  }

  function hide(id: number): void {
    const r = requests.find((x) => x.id === id);
    if (r) {
      r.hidden = true;
      save();
    }
  }

  function setPaused(on: boolean): void {
    paused = !!on;
    log(paused ? "[paused] requests paused" : "[paused] requests open again");
  }

  function retry(id: number): void {
    const r = requests.find((x) => x.id === id);
    if (r && r.status === "failed") {
      r.status = "queued";
      delete r.error;
      save();
      processQueue();
    }
  }

  // New key = old QR codes / shared links stop working. Guests must scan the new QR code.
  function rotateKey(): void {
    partyKey = newPartyKey();
    o.onPartyKey(partyKey);
    log("[key] rotated, old QR codes no longer work");
  }

  // QR code pointing at PUBLIC_URL (works on mobile data) when set; `ip` forces a WiFi-only QR code
  // for that network card instead (e.g. no internet at the venue).
  async function qr(ipArg: string | null): Promise<QrInfo> {
    const ips = lanIps();
    const ip = ipArg && ips.includes(ipArg) ? ipArg : null;
    const isPublic = !!PUBLIC_URL && !ip;
    const base = isPublic ? PUBLIC_URL! : lanUrl(ip);
    const link = `${base}/?k=${partyKey}`;
    const svg = await QRCode.toString(link, {
      type: "svg",
      margin: 1,
      errorCorrectionLevel: "M"
    });
    return {
      url: base,
      link,
      svg,
      isPublic,
      selectedIp: ip,
      options: [
        ...(PUBLIC_URL ? [{ label: "Internet (no WiFi needed)", ip: null }] : []),
        ...ips.map((x) => ({ label: `WiFi ${x}`, ip: x }))
      ]
    };
  }

  // Older versions could store titles/paths with broken accents (U+FFFD). The file on disk has the
  // right name, so take title and path from it.
  function repairBrokenNames(): void {
    let fixed = 0;
    for (const r of requests) {
      if (!/\uFFFD/.test(`${r.title || ""}${r.file || ""}`)) continue;
      const existing = findExistingFile(r.tag);
      if (!existing) continue;
      r.file = existing;
      if (!r.title || /\uFFFD/.test(r.title)) r.title = titleFromFile(existing);
      fixed++;
    }
    if (fixed) {
      log(`[repair] fixed ${fixed} broken song name(s)`);
      save();
    }
  }

  // ---------- start / stop ----------

  let server: Server | null = null;
  const sockets = new Set<Socket>();

  function start(): Promise<void> {
    try {
      fs.mkdirSync(OUT_DIR, { recursive: true });
    } catch (e) {
      throw new Error(
        `The download folder ${OUT_DIR} can't be used: connect its drive, or pick another folder in the settings (${errorText(e)})`,
        { cause: e }
      );
    }
    if (!fs.existsSync(path.join(webDist, "index.html"))) {
      log(`[warn] guest page not built (${webDist}): run \`pnpm --filter song-request-web build\``);
    }
    repairBrokenNames();
    return new Promise((resolve, reject) => {
      const srv = guest.listen(GUEST_PORT, "0.0.0.0");
      srv.once("error", reject);
      srv.once("listening", () => {
        server = srv;
        srv.on("connection", (sock) => {
          sockets.add(sock);
          sock.on("close", () => sockets.delete(sock));
        });
        log(
          `guest page on port ${GUEST_PORT} (WiFi: ${lanUrl()})${PUBLIC_URL ? `, public: ${PUBLIC_URL}` : ""}; downloads to ${OUT_DIR}`
        );
        if (interrupted.length) {
          busy = true;
          cleanup = Promise.all(interrupted.map(removeUnfinished)).then(() => {
            busy = false;
            processQueue();
          });
        } else processQueue();
        resolve();
      });
    });
  }

  // Resolves once the guest port is closed and a running download has exited (its job is back
  // in the queue and saved), so a new instance started right after never downloads the same song.
  function stop(): Promise<void> {
    stopped = true;
    clearInterval(pruneTimer);
    const proc = currentProc;
    const procDone = proc
      ? new Promise<void>((resolve) => {
          proc.once("close", () => resolve());
          setTimeout(resolve, 5000); // never hang a stop on a stuck process
          killTree(proc);
        })
      : Promise.resolve();
    const srv = server;
    server = null;
    const closed = srv
      ? new Promise<void>((resolve) => {
          srv.close(() => resolve());
          for (const sock of sockets) sock.destroy(); // keep-alive connections would hold close() open
        })
      : Promise.resolve();
    // after the process: then its files are released and removed before a new instance starts
    return Promise.all([procDone, closed])
      .then(() => cleanup)
      .then(() => {
        over = true;
      });
  }

  return {
    start,
    stop,
    listRequests,
    hide,
    retry,
    setPaused,
    isPaused: () => paused,
    rotateKey,
    qr,
    lanUrl: () => lanUrl(),
    outDir: OUT_DIR
  };
}
