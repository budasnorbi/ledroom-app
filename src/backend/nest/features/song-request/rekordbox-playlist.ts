import net from "net";
import os from "os";
import path from "path";

/** StemMixer's command channel inside rekordbox (rekordbox/src/stemmixer.cpp "request playlist"). */
export function stemMixerAddress(platform = process.platform): string {
  return platform === "win32"
    ? "\\\\.\\pipe\\StemMixerRequests"
    : path.join(os.homedir(), "Library", "Application Support", "StemMixer", "requests.sock");
}

/** What LEDroom keeps for the rekordbox playlist (song-request.json). */
export interface RekordboxPlaylistStored {
  enabled: boolean;
  /** A normal playlist in rekordbox that requests are added to (made once by the DJ for now). */
  playlist: string;
}

export const DEFAULT_REKORDBOX_PLAYLIST: RekordboxPlaylistStored = {
  enabled: true,
  playlist: "Party Requests"
};

export interface RekordboxPlaylistStatus extends RekordboxPlaylistStored {
  /** StemMixer answered PING ("StemMixer 7.2.20"), else null. */
  stemMixer: string | null;
  lastError: string | null;
}

export type RekordboxResult =
  { status: "added"; playlist: string } | { status: "failed"; error: string };

/** Sends one command line and resolves with StemMixer's one reply line. */
export function sendCommand(
  line: string,
  address = stemMixerAddress(),
  timeoutMs = 70_000
): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(address);
    let buf = "";
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error("StemMixer did not answer"));
    }, timeoutMs);
    sock.setEncoding("utf8");
    sock.on("connect", () => sock.write(`${line}\n`));
    sock.on("data", (d: string) => {
      buf += d;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      clearTimeout(timer);
      sock.end();
      resolve(buf.slice(0, nl).trim());
    });
    // rekordbox quit before its answer (after an answer or an error this changes nothing)
    sock.on("close", () => {
      clearTimeout(timer);
      reject(new Error("StemMixer did not answer"));
    });
    sock.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        // ECONNREFUSED: macOS leaves the socket file behind when rekordbox quits
        e.code === "ENOENT" || e.code === "ECONNREFUSED"
          ? new Error("rekordbox with StemMixer is not running")
          : e.code === "EBUSY" || e.code === "EPIPE"
            ? new Error("StemMixer is busy, try again")
            : e
      );
    });
  });
}

/** A request's file that is not in rekordbox yet. */
export interface WaitingFile {
  id: number;
  file: string;
}

interface Deps {
  load: () => RekordboxPlaylistStored;
  save: (s: RekordboxPlaylistStored) => void;
  report: (id: number, result: RekordboxResult) => void;
  log: (msg: string) => void;
  /** Keeps the files not in rekordbox yet, for resume() after a restart. */
  saveWaiting?: (waiting: WaitingFile[]) => void;
  send?: (line: string) => Promise<string>;
  /** How often files waiting for rekordbox are tried again (tests shorten it). */
  retryMs?: number;
}

/**
 * Adds every request's audio file to a rekordbox playlist through StemMixer,
 * which runs rekordbox's own import inside the rekordbox process: downloads
 * join the collection (analysed by rekordbox), tracks already in it keep their
 * cues. One file at a time, in request order; a file in the queue is not queued twice.
 */
export class RekordboxPlaylist {
  private queue: Promise<void> = Promise.resolve();
  /** Playlist and file of what is in the queue, with the request it is for. */
  private readonly queued = new Map<string, number>();
  /** Every request whose file is not in rekordbox yet (queued or failed). */
  private readonly waiting = new Map<number, string>();
  private lastError: string | null = null;
  private stemMixer: string | null = null;
  /** ADDs talking to StemMixer right now. */
  private adding = 0;
  /** Files that could not reach rekordbox (not running yet): sent again once StemMixer answers. */
  private readonly failed = new Map<number, string>();
  /** Requests the DJ removed: not sent any more. */
  private readonly forgotten = new Set<number>();
  private retryTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: Deps) {}

  private send(line: string): Promise<string> {
    return (this.deps.send ?? sendCommand)(line);
  }

  /** A connection that fails for a moment (StemMixer starting up) gets a few more tries. */
  private async sendRetrying(line: string): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.send(line);
      } catch (e) {
        if (attempt >= 4 || !/not running|busy/.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }
  }

  configure(patch: Partial<RekordboxPlaylistStored>): void {
    const s = this.deps.load();
    this.deps.save({
      enabled: patch.enabled ?? s.enabled,
      playlist: patch.playlist?.trim() || s.playlist
    });
  }

  /** Settings plus whether StemMixer answers right now. */
  async status(): Promise<RekordboxPlaylistStatus> {
    // an ADD holds the pipe (an import can take a while): keep the last answer instead of timing out
    if (this.adding) {
      this.retryLater(); // files that wait are tried after it
      return { ...this.deps.load(), stemMixer: this.stemMixer, lastError: this.lastError };
    }
    try {
      const r = await (this.deps.send ?? ((l: string) => sendCommand(l, undefined, 3000)))("PING");
      this.stemMixer = r.startsWith("OK ") ? r.slice(3) : null;
    } catch {
      this.stemMixer = null;
    }
    // rekordbox is (back) up: requests that came while it was closed go in now
    if (this.stemMixer) for (const [id, file] of this.failed) this.add(id, file);
    else this.retryLater();
    return { ...this.deps.load(), stemMixer: this.stemMixer, lastError: this.lastError };
  }

  /** A request's file exists (library pick, finished download): add it to the playlist. */
  add(id: number, file: string): void {
    const s = this.deps.load();
    if (!s.enabled || !s.playlist || !file) return;
    const key = `${s.playlist}\n${file.toLowerCase()}`;
    if (this.queued.has(key)) return;
    this.queued.set(key, id);
    this.setWaiting(id, file);
    /** Out of the queue, unless another request took the file over (forget()). */
    const release = () => {
      if (this.queued.get(key) === id) this.queued.delete(key);
    };
    this.queue = this.queue
      .then(async () => {
        if (this.forgotten.has(id)) return release();
        if (/[\t\r\n]/.test(s.playlist) || /[\t\r\n]/.test(file))
          throw new Error("bad characters in name");
        this.adding++;
        const reply = await this.sendRetrying(`ADD ${s.playlist}\t${file}`).finally(
          () => this.adding--
        );
        if (!reply.startsWith("OK")) throw new Error(reply.replace(/^ERR\s*/, "") || "no answer");
        release();
        this.failed.delete(id);
        this.setWaiting(id, null);
        this.lastError = null;
        this.deps.report(id, { status: "added", playlist: s.playlist });
        this.deps.log(`[rekordbox] #${id} added to "${s.playlist}"`);
      })
      .catch((e: Error) => {
        release();
        // these heal by themselves (or once the DJ lifts the protection); a missing playlist or
        // file needs the DJ
        if (
          !this.forgotten.has(id) &&
          /not running|busy|did not answer|window not ready|library protection/.test(e.message)
        ) {
          this.failed.set(id, file);
          this.retryLater();
        } else {
          this.failed.delete(id);
          this.setWaiting(id, null);
        }
        const known = this.lastError === e.message; // tried again and again: logged once
        this.lastError = e.message;
        this.deps.report(id, { status: "failed", error: e.message });
        if (!known) this.deps.log(`[rekordbox] #${id} not added: ${e.message}`);
      });
  }

  /** The DJ removed a request: its file no longer waits for rekordbox. */
  forget(id: number): void {
    this.forgotten.add(id);
    this.failed.delete(id);
    this.setWaiting(id, null);
    // another guest may ask for the same song before its turn comes
    for (const [key, by] of this.queued) if (by === id) this.queued.delete(key);
  }

  /** After a restart: the files that were not in rekordbox yet. */
  resume(waiting: WaitingFile[]): void {
    for (const { id, file } of waiting) this.add(id, file);
  }

  private setWaiting(id: number, file: string | null): void {
    if ((this.waiting.get(id) ?? null) === file) return;
    if (file) this.waiting.set(id, file);
    else this.waiting.delete(id);
    this.deps.saveWaiting?.([...this.waiting].map(([id, file]) => ({ id, file })));
  }

  /** While files wait for rekordbox, ask StemMixer again every RETRY_MS (also with the DJ tab closed). */
  private retryLater(): void {
    if (this.retryTimer || !this.failed.size) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.status();
    }, this.deps.retryMs ?? 10_000);
    this.retryTimer.unref?.();
  }

  /** For tests: resolves when everything queued is done. */
  idle(): Promise<void> {
    return this.queue;
  }
}
