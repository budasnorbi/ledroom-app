// Types of server.js (the song request server LEDroom runs).

export type Source = "youtube" | "soundcloud" | "spotify" | "apple";
export type RequestStatus = "queued" | "downloading" | "done" | "failed";

/** Every setting; the Song Requests tab edits them, LEDroom stores them in its user data. */
export interface SongRequestSettings {
  /** Where downloaded songs go (the folder rekordbox's Explorer points at). */
  outDir: string;
  /** Port of the guest page (all network interfaces). */
  guestPort: number;
  /** "tailscale": publish the guest page with Tailscale Funnel; "none": WiFi only (or another tunnel via publicUrl). */
  tunnel: "tailscale" | "none";
  /** Public https address of another tunnel (Cloudflare...); empty = none / Tailscale's own. */
  publicUrl: string;
  /** Laptop IP used in the WiFi QR code; empty = auto-detect. */
  guestHost: string;
  /** Rejects songs longer than this. */
  maxDurationSec: number;
  /** New songs per guest per 10 min. */
  rateMax: number;
  /** Submits of any kind per guest per 10 min. */
  rateAttempts: number;
  /** New songs for the whole party per 10 min. */
  rateGlobal: number;
  /** Link previews per guest per 10 min. */
  ratePreview: number;
  /** Previews for the whole party per 10 min. */
  ratePreviewGlobal: number;
  /** Songs waiting to download. */
  maxQueued: number;
  /** Kill a single download if it hangs this long. */
  downloadTimeoutSec: number;
  /** yt-dlp executable. */
  ytdlp: string;
}

export const DEFAULT_SETTINGS: SongRequestSettings;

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
}

export interface RequestList {
  outDir: string;
  requests: SongRequest[];
}

export interface QrInfo {
  url: string;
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
  /** New QR key: old QR codes, links and guest cookies stop working. */
  rotateKey(): void;
  /** QR code for the public address, or for one WiFi address (`ip`). */
  qr(ip: string | null): Promise<QrInfo>;
  lanUrl(): string;
  readonly outDir: string;
}

export function createSongRequestServer(options: {
  settings: Partial<SongRequestSettings>;
  partyKey: string;
  onPartyKey: (key: string) => void;
  dataFile: string;
  webDist: string;
  log?: (msg: string) => void;
}): SongRequestServer;
