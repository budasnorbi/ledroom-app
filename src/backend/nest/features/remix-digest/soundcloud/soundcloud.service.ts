import { setting } from "../../song-analysis/data-dir";
import { Injectable, Logger } from "@nestjs/common";
import type { RawTrack } from "../lib/candidate";
import { SettingsService } from "../settings/settings.service";
import { BudgetService } from "./budget.service";
import {
  idsResponseSchema,
  meSchema,
  scTrackSchema,
  searchResponseSchema,
  streamResponseSchema,
  toRawTrack
} from "./sc-schemas";

export type ScErrorKind = "auth" | "rate_limit" | "schema" | "http" | "network";

export class ScError extends Error {
  constructor(
    readonly kind: ScErrorKind,
    message: string
  ) {
    super(message);
    this.name = "ScError";
  }
}

const API = "https://api-v2.soundcloud.com";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const MIN_GAP_MS = 1100;
const MAX_429_WAIT_MS = 65_000;
const MAX_ASSET_FETCHES = 2;

/** The user's SoundCloud login token (the oauth_token cookie), for the Following tab. */
export const oauthToken = () => setting("SC_OAUTH_TOKEN")?.trim() || undefined;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Seconds to wait before a 429 retry, per https://developers.soundcloud.com/docs/api/rate-limits.html:
 * `Retry-After` (seconds) first, then `X-Ratelimit-Reset` (unix epoch seconds). Null when neither is present.
 */
export function rateLimitWaitMs(res: Pick<Response, "headers">): number | null {
  const retryAfter = res.headers.get("Retry-After");
  if (retryAfter && /^\d+$/.test(retryAfter))
    return Math.max(MIN_GAP_MS, Number(retryAfter) * 1000);
  const reset = res.headers.get("X-Ratelimit-Reset");
  if (reset && /^\d+$/.test(reset)) return Math.max(MIN_GAP_MS, Number(reset) * 1000 - Date.now());
  return null;
}

/**
 * Client for SoundCloud's undocumented api-v2. Every request (including client_id extraction)
 * goes through the daily budget and a ~1 req/s throttle.
 */
@Injectable()
export class SoundcloudService {
  private readonly log = new Logger("SoundCloud");
  private lastRequestAt = 0;
  private gate: Promise<void> = Promise.resolve();

  constructor(
    private readonly budget: BudgetService,
    private readonly settings: SettingsService
  ) {}

  clientIdSource(cached: string | null): "env" | "cached" | "none" {
    if (setting("SC_CLIENT_ID")) return "env";
    return cached ? "cached" : "none";
  }

  /** Waits for this request's slot: callers queue up, so a run and a page search together still keep MIN_GAP_MS apart. */
  private throttle(): Promise<void> {
    const slot = this.gate.then(async () => {
      const wait = MIN_GAP_MS - (Date.now() - this.lastRequestAt);
      if (wait > 0) await sleep(wait);
      this.lastRequestAt = Date.now();
    });
    this.gate = slot;
    return slot;
  }

  private async fetchCounted(
    url: string,
    accept: string,
    extra: Record<string, string> = {}
  ): Promise<Response> {
    await this.budget.consume();
    await this.throttle();
    let res: Response;
    try {
      res = await fetch(url, {
        headers: {
          "User-Agent": UA,
          Accept: accept,
          "Accept-Language": "en-US,en;q=0.9",
          ...extra
        },
        signal: AbortSignal.timeout(20_000)
      });
    } catch (e) {
      throw new ScError("network", `Network error: ${(e as Error).message}`);
    }
    if (res.status === 429) {
      const waitMs = rateLimitWaitMs(res);
      if (waitMs !== null && waitMs <= MAX_429_WAIT_MS) {
        this.log.warn(
          `429 Too Many Requests; honoring Retry-After, waiting ~${Math.ceil(waitMs / 1000)}s and retrying (costs 1 more budget request)`
        );
        await sleep(waitMs);
        return this.fetchCounted(url, accept, extra);
      }
      throw new ScError("rate_limit", "SoundCloud returned 429 Too Many Requests");
    }
    return res;
  }

  private async getClientId(): Promise<string> {
    const env = setting("SC_CLIENT_ID")?.trim();
    if (env) return env;
    const st = this.settings.state();
    return st.clientId ?? this.refreshClientId();
  }

  /** Extract client_id from soundcloud.com's JS bundles (1 + up to 2 requests). */
  async refreshClientId(): Promise<string> {
    if (setting("SC_CLIENT_ID")) {
      throw new ScError(
        "auth",
        "SC_CLIENT_ID was rejected (401/403). Copy a fresh client_id from browser DevTools."
      );
    }
    this.log.log("Extracting client_id from soundcloud.com");
    const home = await this.fetchCounted("https://soundcloud.com/", "text/html");
    if (!home.ok) throw new ScError("http", `soundcloud.com returned ${home.status}`);
    const html = await home.text();
    const scripts = [
      ...html.matchAll(/<script[^>]+src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)
    ]
      .map((m) => m[1])
      .reverse();
    if (scripts.length === 0)
      throw new ScError(
        "auth",
        "No JS bundles found on soundcloud.com. Set SC_CLIENT_ID manually."
      );

    for (const src of scripts.slice(0, MAX_ASSET_FETCHES)) {
      const r = await this.fetchCounted(src, "*/*");
      if (!r.ok) continue;
      const js = await r.text();
      const m =
        js.match(/client_id\s*[:=]\s*"([a-zA-Z0-9]{32})"/) ??
        js.match(/client_id=([a-zA-Z0-9]{32})/);
      if (m) {
        this.settings.updateState({ clientId: m[1], clientIdFetchedAt: new Date() });
        return m[1];
      }
    }
    throw new ScError(
      "auth",
      "Could not extract client_id from soundcloud.com bundles. Set SC_CLIENT_ID manually."
    );
  }

  /**
   * `path` is an api-v2 path, or a full `next_href` URL from a previous page. `auth` sends the
   * user's login token (SC_OAUTH_TOKEN) for the `/me` and `/stream` endpoints.
   */
  private async api(
    path: string,
    params: Record<string, string | number | undefined> = {},
    auth = false
  ): Promise<unknown> {
    const token = auth ? oauthToken() : undefined;
    if (auth && !token) throw new ScError("auth", "SC_OAUTH_TOKEN is not set in .env");
    const headers: Record<string, string> = token ? { Authorization: `OAuth ${token}` } : {};
    const build = (clientId: string) => {
      const u = new URL(path.startsWith("https://") ? path : API + path);
      if (u.origin !== API) throw new ScError("http", `Refusing to call ${u.origin}`);
      for (const [k, v] of Object.entries(params))
        if (v !== undefined) u.searchParams.set(k, String(v));
      u.searchParams.set("client_id", clientId);
      return u.toString();
    };

    let res = await this.fetchCounted(build(await this.getClientId()), "application/json", headers);
    if (token && res.status === 401)
      throw new ScError(
        "auth",
        "SoundCloud rejected SC_OAUTH_TOKEN (401): copy a fresh oauth_token cookie from soundcloud.com"
      );
    if (res.status === 401 || res.status === 403) {
      this.log.warn(`client_id rejected (${res.status}); re-extracting once`);
      res = await this.fetchCounted(
        build(await this.refreshClientId()),
        "application/json",
        headers
      );
      if (res.status === 401 || res.status === 403) {
        throw new ScError(
          "auth",
          `SoundCloud rejected a freshly extracted client_id (${res.status})`
        );
      }
    }
    if (res.status === 404)
      throw new ScError("http", `SoundCloud ${path.split("?")[0]} not found (404)`);
    if (res.status === 429)
      throw new ScError("rate_limit", "SoundCloud returned 429 Too Many Requests");
    if (!res.ok) throw new ScError("http", `SoundCloud ${path} returned ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw new ScError("schema", `SoundCloud ${path} returned invalid JSON`);
    }
  }

  async searchTracks(
    q: string,
    opts: { createdAt?: "last_week" | "last_month" | "last_year" } = {}
  ): Promise<RawTrack[]> {
    const data = await this.api("/search/tracks", {
      q,
      limit: 200,
      offset: 0,
      linked_partitioning: 1,
      "filter.created_at": opts.createdAt
    });
    const parsed = searchResponseSchema.safeParse(data);
    if (!parsed.success)
      throw new ScError("schema", `search response: ${parsed.error.issues[0]?.message}`);
    return parseTracks(parsed.data.collection, "search");
  }

  /** The logged-in user's id. */
  async meId(): Promise<string> {
    const r = meSchema.safeParse(await this.api("/me", {}, true));
    if (!r.success) throw new ScError("schema", `/me response: ${r.error.issues[0]?.message}`);
    return String(r.data.id);
  }

  /**
   * Track ids the user liked or reposted (undocumented endpoints, checked live 2026-12-07:
   * at most 200 ids a page; a higher limit is refused with 400).
   */
  async myTrackIds(kind: "likes" | "reposts", maxPages = 10): Promise<Set<string>> {
    const ids = new Set<string>();
    let next: string | null = `/me/track_${kind}/ids`;
    for (let page = 0; next && page < maxPages; page++) {
      const r = idsResponseSchema.safeParse(
        await this.api(next, page === 0 ? { limit: 200, linked_partitioning: 1 } : {}, true)
      );
      if (!r.success) throw new ScError("schema", `${kind} ids: ${r.error.issues[0]?.message}`);
      for (const id of r.data.collection) ids.add(String(id));
      next = r.data.next_href ?? null;
    }
    return ids;
  }

  /**
   * Tracks posted or reposted by the people the user follows, newest first, back to `since`
   * (at most `maxPages` requests of 100). A track posted twice keeps its newest post.
   */
  async stream(since: Date, maxPages: number): Promise<{ track: RawTrack; postedAt: Date }[]> {
    const out = new Map<string, { track: RawTrack; postedAt: Date }>();
    let next: string | null = "/stream";
    for (let page = 0; next && page < maxPages; page++) {
      const r = streamResponseSchema.safeParse(
        await this.api(next, page === 0 ? { limit: 100, linked_partitioning: 1 } : {}, true)
      );
      if (!r.success) throw new ScError("schema", `stream: ${r.error.issues[0]?.message}`);
      let reachedSince = false;
      for (const item of r.data.collection) {
        const postedAt = new Date(item.created_at ?? 0);
        if (postedAt < since) reachedSince = true;
        if (!item.type.startsWith("track") || postedAt < since) continue;
        const t = scTrackSchema.safeParse(item.track);
        if (!t.success) continue;
        const track = toRawTrack(t.data);
        if (!out.has(track.id)) out.set(track.id, { track, postedAt });
      }
      next = reachedSince ? null : (r.data.next_href ?? null);
    }
    return [...out.values()];
  }
}

function parseTracks(items: unknown[], ctx: string): RawTrack[] {
  const out: RawTrack[] = [];
  let bad = 0;
  let firstError = "";
  for (const item of items) {
    if (
      item &&
      typeof item === "object" &&
      "kind" in item &&
      (item as { kind: unknown }).kind !== "track"
    )
      continue;
    const r = scTrackSchema.safeParse(item);
    if (r.success) out.push(toRawTrack(r.data));
    else {
      bad++;
      firstError ||= r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    }
  }
  if (items.length > 0 && bad > items.length / 2) {
    throw new ScError(
      "schema",
      `${ctx}: ${bad}/${items.length} tracks failed validation (${firstError})`
    );
  }
  return out;
}
