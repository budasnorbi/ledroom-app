import { randomBytes, createHash } from "crypto";

/** A Navidrome login: the native API token (song paths) and Subsonic credentials (playlists). */
export interface NavidromeSession {
  url: string;
  username: string;
  token: string;
  subsonicSalt: string;
  subsonicToken: string;
}

export interface NavidromePlaylist {
  id: string;
  name: string;
  songCount?: number;
  /** The list holds other users' public playlists too. */
  owner?: string;
}

const TIMEOUT_MS = 30_000;
const SONG_PAGE = 5000;

/** The server address without spaces or trailing slashes, as one address can be written. */
export const base = (url: string) => url.trim().replace(/\/+$/, "");

async function json<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Trying again does not help: only another password in the server list does. */
export class LoginRefused extends Error {}

export async function login(
  url: string,
  username: string,
  password: string
): Promise<NavidromeSession> {
  const res = await fetch(`${base(url)}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (res.status === 401) throw new LoginRefused("wrong username or password");
  const body = await json<Partial<NavidromeSession>>(res, "login");
  if (!body.token) throw new Error("login: no token in the answer (is this a Navidrome server?)");
  // older servers leave the Subsonic token out: make one from the password
  const salt = body.subsonicSalt ?? randomBytes(6).toString("hex");
  const subsonicToken =
    body.subsonicToken ??
    createHash("md5")
      .update(password + salt)
      .digest("hex");
  return { url: base(url), username, token: body.token, subsonicSalt: salt, subsonicToken };
}

/** Every song's id and file path (native API: the Subsonic one reports made-up paths). */
export async function allSongs(s: NavidromeSession): Promise<{ id: string; path: string }[]> {
  const songs: { id: string; path: string }[] = [];
  for (let start = 0; ; start += SONG_PAGE) {
    const res = await fetch(
      `${s.url}/api/song?_start=${start}&_end=${start + SONG_PAGE}&_sort=id&_order=ASC`,
      {
        headers: { "x-nd-authorization": `Bearer ${s.token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS)
      }
    );
    const page = await json<{ id: string; path: string }[]>(res, "song list");
    for (const { id, path } of page) songs.push({ id, path });
    if (page.length < SONG_PAGE) return songs;
  }
}

/** A Subsonic API call (POSTed as a form: playlists can hold hundreds of song ids). */
export async function subsonic<T>(
  s: NavidromeSession,
  method: string,
  params: Record<string, string | string[]> = {}
): Promise<T> {
  const body = new URLSearchParams({
    u: s.username,
    t: s.subsonicToken,
    s: s.subsonicSalt,
    v: "1.16.1",
    c: "LEDroom",
    f: "json"
  });
  for (const [k, v] of Object.entries(params))
    for (const one of Array.isArray(v) ? v : [v]) body.append(k, one);
  const res = await fetch(`${s.url}/rest/${method}`, {
    method: "POST",
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const answer = (
    await json<{ "subsonic-response": T & { status: string; error?: { message: string } } }>(
      res,
      method
    )
  )["subsonic-response"];
  if (answer.status !== "ok") throw new Error(`${method}: ${answer.error?.message ?? "failed"}`);
  return answer;
}

export async function playlists(s: NavidromeSession): Promise<NavidromePlaylist[]> {
  const r = await subsonic<{ playlists?: { playlist?: NavidromePlaylist[] } }>(s, "getPlaylists");
  return r.playlists?.playlist ?? [];
}

const segments = (p: string) =>
  p
    .normalize("NFC")
    .toLowerCase()
    .split(/[\\/]+/)
    .filter(Boolean);

/**
 * Finds the Navidrome song of a local file by its path: the same file name, and
 * when several share it, the one whose path ends with the most of the local
 * folders. Navidrome sees the library under another root (/music, a share), so
 * only the tail of the path can match. Null when nothing (or no single best) does.
 */
export function songMatcher(songs: { id: string; path: string }[]) {
  const byName = new Map<string, { id: string; segs: string[] }[]>();
  for (const song of songs) {
    const segs = segments(song.path);
    const name = segs.at(-1);
    if (!name) continue;
    const list = byName.get(name) ?? [];
    list.push({ id: song.id, segs });
    byName.set(name, list);
  }
  return (localPath: string): string | null => {
    const local = segments(localPath);
    const candidates = byName.get(local.at(-1) ?? "") ?? [];
    if (candidates.length < 2) return candidates[0]?.id ?? null;
    const shared = (segs: string[]) => {
      let n = 0;
      while (n < segs.length && n < local.length && segs.at(-1 - n) === local.at(-1 - n)) n++;
      return n;
    };
    const scored = candidates.map((c) => ({ id: c.id, n: shared(c.segs) }));
    const best = Math.max(...scored.map((c) => c.n));
    const top = scored.filter((c) => c.n === best);
    return top.length === 1 ? top[0].id : null;
  };
}

const SCAN_POLL_MS = 2000;
const SCAN_TIMEOUT_MS = 10 * 60_000;

/**
 * A quick library scan, waited for. False when it couldn't run (the account is not
 * an admin, the scan took too long): the sync goes on with the songs it has.
 */
export async function scanLibrary(
  s: NavidromeSession,
  log: { warn(message: string): void },
  pollMs = SCAN_POLL_MS
): Promise<boolean> {
  type Scan = { scanStatus?: { scanning?: boolean } };
  try {
    let status = await subsonic<Scan>(s, "startScan");
    const until = Date.now() + SCAN_TIMEOUT_MS;
    while (status.scanStatus?.scanning) {
      if (Date.now() > until) throw new Error("still scanning after 10 minutes");
      await new Promise((r) => setTimeout(r, pollMs));
      status = await subsonic<Scan>(s, "getScanStatus");
    }
    return true;
  } catch (error) {
    log.warn(`Navidrome scan at ${s.url} skipped: ${(error as Error).message}`);
    return false;
  }
}
