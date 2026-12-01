import crypto from "crypto";
import http from "http";
import type { SpotifyTrack } from "./spotify-match";

/** Loopback address the Spotify app must list as its Redirect URI (Spotify allows http only here). */
export const SPOTIFY_REDIRECT_PORT = 43827;
export const SPOTIFY_REDIRECT_URI = `http://127.0.0.1:${SPOTIFY_REDIRECT_PORT}/callback`;
const SCOPES = "playlist-modify-private playlist-modify-public";
const ACCOUNTS = "https://accounts.spotify.com";
const API = "https://api.spotify.com/v1";
const LOGIN_TIMEOUT_MS = 5 * 60_000;

interface TokenSet {
  access: string;
  /** epoch ms */
  expiresAt: number;
  refresh: string;
}

const base64url = (b: Buffer) => b.toString("base64url");

export class SpotifyError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
  }
}

/**
 * The Spotify Web API as the DJ's own account, through the DJ's own Spotify
 * app (Development Mode: the owner has Premium, up to 5 users). Login is the
 * Authorization Code flow with PKCE (no client secret) through the browser,
 * with the code coming back to a loopback address. Only the refresh token is
 * kept (by the caller, encrypted); access tokens live an hour.
 */
export class SpotifyClient {
  private token: TokenSet | null = null;

  constructor(
    private readonly clientId: string,
    refreshToken: string | null,
    /** Spotify may hand out a new refresh token on every refresh: persist it. */
    private readonly onRefreshToken: (token: string) => void
  ) {
    if (refreshToken) this.token = { access: "", expiresAt: 0, refresh: refreshToken };
  }

  get loggedIn(): boolean {
    return !!this.token;
  }

  /**
   * Opens Spotify's login page (via `open`, the system browser) and waits for
   * the code on the loopback address; resolves once logged in.
   */
  async login(open: (url: string) => Promise<void>): Promise<void> {
    const verifier = base64url(crypto.randomBytes(48));
    const challenge = base64url(crypto.createHash("sha256").update(verifier).digest());
    const state = base64url(crypto.randomBytes(16));
    const code = await new Promise<string>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const url = new URL(req.url ?? "/", SPOTIFY_REDIRECT_URI);
        if (url.pathname !== "/callback") {
          res.writeHead(404).end();
          return;
        }
        const ok = url.searchParams.get("state") === state && url.searchParams.get("code");
        res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8" });
        res.end(
          `<!doctype html><meta charset="utf-8"><title>LEDroom</title><body style="font-family:system-ui;text-align:center;padding:48px">` +
            (ok
              ? "<h2>Spotify connected</h2><p>You can close this tab and go back to LEDroom.</p>"
              : `<h2>Spotify login failed</h2><p>${url.searchParams.get("error") ?? "Try again from LEDroom."}</p>`) +
            "</body>"
        );
        done(
          ok ? null : new SpotifyError(url.searchParams.get("error") ?? "login failed"),
          ok || ""
        );
      });
      const timer = setTimeout(
        () => done(new SpotifyError("Spotify login timed out")),
        LOGIN_TIMEOUT_MS
      );
      const done = (err: Error | null, value = "") => {
        clearTimeout(timer);
        server.close();
        if (err) reject(err);
        else resolve(value);
      };
      server.once("error", (e: NodeJS.ErrnoException) =>
        done(
          new SpotifyError(
            e.code === "EADDRINUSE"
              ? `Port ${SPOTIFY_REDIRECT_PORT} is in use: close what uses it and try again`
              : e.message
          )
        )
      );
      server.listen(SPOTIFY_REDIRECT_PORT, "127.0.0.1", () => {
        const auth = new URL(`${ACCOUNTS}/authorize`);
        auth.search = new URLSearchParams({
          client_id: this.clientId,
          response_type: "code",
          redirect_uri: SPOTIFY_REDIRECT_URI,
          scope: SCOPES,
          state,
          code_challenge_method: "S256",
          code_challenge: challenge
        }).toString();
        open(auth.toString()).catch((e: Error) => done(e));
      });
    });
    await this.tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: SPOTIFY_REDIRECT_URI,
      code_verifier: verifier
    });
  }

  logout(): void {
    this.token = null;
  }

  private async tokenRequest(params: Record<string, string>): Promise<void> {
    const r = await fetch(`${ACCOUNTS}/api/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...params, client_id: this.clientId }),
      signal: AbortSignal.timeout(15_000)
    });
    const body = (await r.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      refresh_token?: string;
      error?: string;
      error_description?: string;
    };
    if (!r.ok || !body.access_token) {
      if (body.error === "invalid_grant") this.token = null; // revoked / expired: log in again
      throw new SpotifyError(
        `Spotify login: ${body.error_description ?? body.error ?? r.status}`,
        r.status
      );
    }
    const refresh = body.refresh_token ?? this.token?.refresh ?? "";
    this.token = {
      access: body.access_token,
      expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 - 60_000,
      refresh
    };
    if (body.refresh_token) this.onRefreshToken(body.refresh_token);
  }

  private async accessToken(): Promise<string> {
    if (!this.token) throw new SpotifyError("Not connected to Spotify");
    if (Date.now() >= this.token.expiresAt) {
      await this.tokenRequest({ grant_type: "refresh_token", refresh_token: this.token.refresh });
    }
    return this.token!.access;
  }

  /** One API call; waits out one rate limit (429 + Retry-After). */
  private async api<T>(method: string, path: string, body?: unknown, retried = false): Promise<T> {
    const r = await fetch(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await this.accessToken()}`,
        ...(body ? { "content-type": "application/json" } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000)
    });
    if (r.status === 429 && !retried) {
      const wait = Math.min(30, Number(r.headers.get("retry-after")) || 2);
      await new Promise((res) => setTimeout(res, wait * 1000));
      return this.api(method, path, body, true);
    }
    if (r.status === 401 && !retried && this.token) {
      this.token.expiresAt = 0; // token went stale early: refresh once
      return this.api(method, path, body, true);
    }
    const data = (await r.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!r.ok) {
      throw new SpotifyError(`Spotify: ${data.error?.message ?? r.statusText}`, r.status);
    }
    return data;
  }

  me(): Promise<{ id: string; display_name: string | null }> {
    return this.api("GET", "/me");
  }

  async createPlaylist(name: string, description: string): Promise<{ id: string; url: string }> {
    const p = await this.api<{ id: string; external_urls?: { spotify?: string } }>(
      "POST",
      "/me/playlists",
      { name, description, public: false }
    );
    return {
      id: p.id,
      url: p.external_urls?.spotify ?? `https://open.spotify.com/playlist/${p.id}`
    };
  }

  async addToPlaylist(playlistId: string, uri: string): Promise<void> {
    await this.api("POST", `/playlists/${encodeURIComponent(playlistId)}/items`, { uris: [uri] });
  }

  /** Moves the track at `from` so it sits at position `to` (0-based). */
  async moveInPlaylist(playlistId: string, from: number, to: number): Promise<void> {
    await this.api("PUT", `/playlists/${encodeURIComponent(playlistId)}/items`, {
      range_start: from,
      insert_before: from < to ? to + 1 : to
    });
  }

  async removeFromPlaylist(playlistId: string, uri: string): Promise<void> {
    await this.api("DELETE", `/playlists/${encodeURIComponent(playlistId)}/items`, {
      items: [{ uri }]
    });
  }

  async getTrack(id: string): Promise<SpotifyTrack> {
    return this.api("GET", `/tracks/${encodeURIComponent(id)}`);
  }

  async search(q: string): Promise<SpotifyTrack[]> {
    // Development Mode: at most 10 results per search
    const r = await this.api<{ tracks?: { items?: SpotifyTrack[] } }>(
      "GET",
      `/search?${new URLSearchParams({ q, type: "track", limit: "10" })}`
    );
    return r.tracks?.items ?? [];
  }
}
