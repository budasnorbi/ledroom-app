// Types of server.js (the song request server LEDroom runs).

/** "library": picked from the DJ's own collection (catalog), nothing to download. */
export type Source = "youtube" | "soundcloud" | "spotify" | "apple" | "library";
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
  /** Songs from the DJ's library per guest per 10 min (no download, so separate from rateMax). */
  rateLibrary: number;
  /** LEDroom shows new requests in an always-on-top corner card (over rekordbox in full screen). */
  alertOverlay: boolean;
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
  /** Library requests: the track's key (Camelot) and BPM. */
  key?: string | null;
  bpm?: number | null;
  /** Library requests: guests who asked for it tonight (1 = only the first). */
  votes?: number;
  /** Time of the last vote. */
  votedAt?: string;
  /** What became of it on Spotify (tonight's request playlist). */
  spotify?: SpotifyResult;
  /** What became of it in the rekordbox request playlist (through StemMixer). */
  rekordbox?: { status: "added"; playlist: string } | { status: "failed"; error: string };
}

export type SpotifyResult =
  | { status: "added"; uri: string; name: string; playlist: string }
  | { status: "not-found" }
  | { status: "failed"; error: string };

/** A request whose song is known, for LEDroom's Spotify playlist. */
export interface ReadySong {
  id: number;
  source: Source;
  /** "sp-<Spotify track id>" for Spotify links. */
  tag: string;
  title: string;
  artists: string[];
  durationSec: number | null;
  /** Camelot key when known (library picks), for the playlist's order. */
  key: string | null;
}

/** A new request or a new vote, for LEDroom's alert. */
export interface RequestAlert {
  id: number;
  source: Source;
  title: string;
  artists: string[];
  votes: number;
}

/** A library track as guests see it: the song only (no key, BPM or file path). */
export interface CatalogTrack {
  id: string;
  title: string;
  artist: string | null;
}

/** GET /api/catalog (guest) */
export interface CatalogPage {
  /** The order follows the track playing now (else it is by artist). */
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
  setSpotify(id: number, info: SpotifyResult): void;
  setRekordbox(id: number, info: NonNullable<SongRequest["rekordbox"]>): void;
  /** Paused: the guest page stays up but searches and sends get 423 "Requests are paused". */
  setPaused(on: boolean): void;
  isPaused(): boolean;
  /** Party / venue name in the guest page's header. */
  setParty(name: string): void;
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
  /** Lets guests browse and request from the DJ's library; without it /api/catalog is 404. */
  catalog?: SongCatalog;
  /** Called on every new request and every new vote. */
  onRequest?: (alert: RequestAlert) => void;
  /** The song of a request is known: at once for Spotify / Apple Music / library, after the download for YouTube / SoundCloud. */
  onReady?: (song: ReadySong) => void;
  /** A request's audio file exists: a library pick at once, a download when it finished. */
  onFile?: (file: { id: number; file: string }) => void;
  /** Another guest asked for a library song: its new vote count (no alert, playlist order). */
  onVote?: (vote: { id: number; votes: number }) => void;
  /** Start paused. */
  paused?: boolean;
  /** Party / venue name shown on the guest page. */
  party?: string;
}): SongRequestServer;
