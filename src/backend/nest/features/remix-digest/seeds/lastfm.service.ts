import { setting } from "../../song-analysis/data-dir";
import { Injectable } from "@nestjs/common";

export interface SongRef {
  artist: string;
  title: string;
}

interface LfmTrack {
  name?: string;
  artist?: { name?: string } | string;
  listeners?: string;
}

const asArray = <T>(v: T | T[] | undefined): T[] =>
  v === undefined ? [] : Array.isArray(v) ? v : [v];
const artistName = (a: LfmTrack["artist"]) => (typeof a === "string" ? a : (a?.name ?? ""));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Last.fm API (free key). Throttled to ~4 req/s. Does not touch the SoundCloud budget. */
@Injectable()
export class LastfmService {
  private last = 0;

  get enabled(): boolean {
    return !!setting("LASTFM_API_KEY")?.trim();
  }

  private async call(params: Record<string, string | number>): Promise<Record<string, unknown>> {
    if (!this.enabled) throw new Error("LASTFM_API_KEY not set");
    const wait = 260 - (Date.now() - this.last);
    if (wait > 0) await sleep(wait);
    this.last = Date.now();
    const u = new URL("https://ws.audioscrobbler.com/2.0/");
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
    u.searchParams.set("api_key", setting("LASTFM_API_KEY")!.trim());
    u.searchParams.set("format", "json");
    const r = await fetch(u, {
      headers: { "User-Agent": "remix-digest/1.0" },
      signal: AbortSignal.timeout(15_000)
    });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (j.error) {
      const err = new Error(`Last.fm: ${String(j.message ?? j.error)}`) as Error & {
        code?: number;
      };
      err.code = Number(j.error);
      throw err;
    }
    if (!r.ok) throw new Error(`Last.fm returned ${r.status}`);
    return j;
  }

  private toRefs(list: LfmTrack[]): SongRef[] {
    return list
      .map((t) => ({ artist: artistName(t.artist), title: t.name ?? "" }))
      .filter((t) => t.artist && t.title);
  }

  async chartTopTracks(limit = 100): Promise<SongRef[]> {
    const j = await this.call({ method: "chart.gettoptracks", limit });
    return this.toRefs(asArray((j.tracks as { track?: LfmTrack[] })?.track));
  }

  async tagTopTracks(tag: string, limit = 50): Promise<SongRef[]> {
    const j = await this.call({ method: "tag.gettoptracks", tag, limit });
    return this.toRefs(asArray((j.tracks as { track?: LfmTrack[] })?.track));
  }

  async trackListeners(artist: string, title: string): Promise<number | null> {
    try {
      const j = await this.call({ method: "track.getInfo", artist, track: title, autocorrect: 1 });
      const n = Number((j.track as LfmTrack | undefined)?.listeners);
      return Number.isFinite(n) && n > 0 ? n : null;
    } catch (e) {
      if ((e as { code?: number }).code === 6) return null; // track not found
      throw e;
    }
  }

  async similar(artist: string, title: string, limit = 8): Promise<SongRef[]> {
    try {
      const j = await this.call({
        method: "track.getsimilar",
        artist,
        track: title,
        autocorrect: 1,
        limit
      });
      return this.toRefs(asArray((j.similartracks as { track?: LfmTrack[] })?.track));
    } catch (e) {
      if ((e as { code?: number }).code === 6) return [];
      throw e;
    }
  }
}
