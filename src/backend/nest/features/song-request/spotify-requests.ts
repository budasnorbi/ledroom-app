import type { ReadySong, SpotifyResult } from "song-request";
import { keyScore } from "./catalog";
import {
  bestMatch,
  playlistName,
  searchQuery,
  songFromVideo,
  type WantedSong
} from "./spotify-match";
import { SpotifyClient, SpotifyError } from "./spotify.client";

/** A track in tonight's playlist, in Spotify's order. */
export interface PlaylistEntry {
  uri: string;
  /** Requests that asked for it (a link and a library pick can be the same song). */
  ids: number[];
  /** Camelot key when known (library picks), else null. */
  key: string | null;
  votes: number;
  /** epoch ms it was added: the tie breaker. */
  at: number;
}

export interface TonightPlaylist {
  id: string;
  name: string;
  url: string;
  entries: PlaylistEntry[];
}

/** What LEDroom keeps for Spotify (in song-request.json; the token encrypted by the caller). */
export interface SpotifyStored {
  /** Client ID of the DJ's own Spotify app (developer.spotify.com). */
  clientId: string;
  /** Party / venue name: tonight's playlist is "<party> <night>". */
  party: string;
  enabled: boolean;
  /** Refresh token, encrypted (safeStorage) and base64. */
  token?: string;
  user?: string;
  /** Tonight's playlist (older versions kept only `uris`). */
  playlist?: TonightPlaylist | { id: string; name: string; url: string; uris: string[] };
}

export interface SpotifyStatus {
  enabled: boolean;
  clientId: string;
  party: string;
  connected: boolean;
  user: string | null;
  /** The playlist requests go to tonight (created with the first request). */
  playlist: { name: string; url: string | null; count: number };
  lastError: string | null;
}

interface Deps {
  load: () => SpotifyStored;
  save: (s: SpotifyStored) => void;
  /** safeStorage round trip; plain text where it is unavailable. */
  encrypt: (s: string) => string;
  decrypt: (s: string) => string | null;
  /** Writes the outcome onto the request (server.setSpotify), when the server runs. */
  report: (id: number, result: SpotifyResult) => void;
  log: (msg: string) => void;
  /** Camelot key of the track playing now (the playlist's order follows it), or null. */
  nowKey?: () => string | null;
  now?: () => Date;
}

/** In key with what's playing (same, ±1, relative) = 0, unknown key = 1, a clash or a big move = 2. */
export function keyGroup(nowKey: string | null, key: string | null): number {
  if (!nowKey || !key) return 1;
  return keyScore(nowKey, key) >= 0.85 ? 0 : 2;
}

/**
 * The order tonight's playlist should have: songs in key with what's playing
 * first, unknown keys in the middle, the rest last; within each, most votes
 * first, then the earliest request.
 */
export function playlistOrder(
  entries: readonly PlaylistEntry[],
  nowKey: string | null
): PlaylistEntry[] {
  return [...entries].sort(
    (a, b) => keyGroup(nowKey, a.key) - keyGroup(nowKey, b.key) || b.votes - a.votes || a.at - b.at
  );
}

/**
 * Puts every request into tonight's Spotify playlist, which rekordbox shows in
 * its Spotify folder: Spotify links as they are, everything else by a search
 * for artist and title (best match within 15 % of the length). One job at a
 * time, in order; a track is in the playlist once, and the playlist follows
 * playlistOrder() after every change and every new track on the decks.
 */
export class SpotifyRequests {
  private client: SpotifyClient | null = null;
  private queue: Promise<void> = Promise.resolve();
  private lastError: string | null = null;

  constructor(private readonly deps: Deps) {}

  private get stored(): SpotifyStored {
    return this.deps.load();
  }

  private update(patch: Partial<SpotifyStored>): void {
    this.deps.save({ ...this.stored, ...patch });
  }

  /** Tonight's playlist as stored (older `uris` lists become entries), or null. */
  private current(): TonightPlaylist | null {
    const p = this.stored.playlist;
    if (!p || p.name !== playlistName(this.stored.party, this.now())) return null;
    if ("entries" in p) return p;
    return {
      id: p.id,
      name: p.name,
      url: p.url,
      entries: p.uris.map((uri, i) => ({ uri, ids: [], key: null, votes: 1, at: i }))
    };
  }

  private getClient(): SpotifyClient | null {
    const s = this.stored;
    if (!s.clientId) return null;
    if (!this.client) {
      const refresh = s.token ? this.deps.decrypt(s.token) : null;
      this.client = new SpotifyClient(s.clientId, refresh, (t) =>
        this.update({ token: this.deps.encrypt(t) })
      );
    }
    return this.client;
  }

  status(): SpotifyStatus {
    const s = this.stored;
    const current = this.current();
    return {
      enabled: s.enabled,
      clientId: s.clientId,
      party: s.party,
      connected: !!s.token && !!s.clientId,
      user: s.user ?? null,
      playlist: {
        name: playlistName(s.party, this.now()),
        url: current?.url ?? null,
        count: current?.entries.length ?? 0
      },
      lastError: this.lastError
    };
  }

  /** New Client ID / party name / on-off; a new Client ID needs a new login. */
  configure(patch: { clientId?: string; party?: string; enabled?: boolean }): void {
    const s = this.stored;
    const clientId = patch.clientId?.trim() ?? s.clientId;
    const changedApp = clientId !== s.clientId;
    if (changedApp) this.client = null;
    this.update({
      clientId,
      party: patch.party?.trim() ?? s.party,
      enabled: patch.enabled ?? s.enabled,
      ...(changedApp ? { token: undefined, user: undefined } : {})
    });
  }

  async login(open: (url: string) => Promise<void>): Promise<void> {
    const client = this.getClient();
    if (!client) throw new Error("Enter your Spotify app's Client ID first");
    await client.login(open);
    const me = await client.me();
    this.lastError = null;
    this.update({ user: me.display_name || me.id, enabled: true });
  }

  logout(): void {
    this.client?.logout();
    this.client = null;
    this.update({ token: undefined, user: undefined });
  }

  private get active(): boolean {
    const s = this.stored;
    return s.enabled && !!s.token && !!s.clientId;
  }

  /** Runs a job after the ones before it; a failing job doesn't stop the queue. */
  private enqueue(job: () => Promise<void>): void {
    this.queue = this.queue.then(job).catch(() => undefined);
  }

  /** A request's song is known: add it to tonight's playlist (queued, in order). */
  add(song: ReadySong): void {
    if (this.active) this.enqueue(() => this.process(song));
  }

  /** Another guest asked for a request's song: it may move up. */
  vote(id: number, votes: number): void {
    if (!this.active) return;
    this.enqueue(async () => {
      const playlist = this.current();
      const entry = playlist?.entries.find((e) => e.ids.includes(id));
      if (!playlist || !entry) return;
      entry.votes = Math.max(entry.votes, votes);
      this.update({ playlist });
      await this.applyOrder();
    });
  }

  /** The key on the decks changed (a new track is playing): put the playlist in order again. */
  reorder(): void {
    if (this.active) this.enqueue(() => this.applyOrder());
  }

  /** For tests: resolves when everything queued is done. */
  idle(): Promise<void> {
    return this.queue;
  }

  /** The DJ hid a request: its track leaves tonight's playlist (queued after pending adds). */
  remove(uri: string): void {
    this.enqueue(async () => {
      const client = this.getClient();
      const playlist = this.current();
      if (!client?.loggedIn || !playlist) return;
      if (!playlist.entries.some((e) => e.uri === uri)) return;
      try {
        await client.removeFromPlaylist(playlist.id, uri);
        this.update({
          playlist: { ...playlist, entries: playlist.entries.filter((e) => e.uri !== uri) }
        });
        this.deps.log(`[spotify] removed ${uri} from "${playlist.name}"`);
      } catch (e) {
        this.lastError = (e as Error).message;
        this.deps.log(`[spotify] remove failed: ${this.lastError}`);
      }
    });
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** Moves tracks on Spotify until the playlist is in playlistOrder() (one move per misplaced track). */
  private async applyOrder(): Promise<void> {
    const client = this.getClient();
    const playlist = this.current();
    if (!client?.loggedIn || !playlist || playlist.entries.length < 2) return;
    const wanted = playlistOrder(playlist.entries, this.deps.nowKey?.() ?? null);
    const order = [...playlist.entries];
    try {
      for (let i = 0; i < wanted.length; i++) {
        const from = order.indexOf(wanted[i]);
        if (from === i) continue;
        await client.moveInPlaylist(playlist.id, from, i);
        order.splice(i, 0, ...order.splice(from, 1));
      }
    } catch (e) {
      this.lastError = (e as Error).message;
      this.deps.log(`[spotify] reorder failed: ${this.lastError}`);
    } finally {
      this.update({ playlist: { ...playlist, entries: order } });
    }
  }

  private async process(song: ReadySong): Promise<void> {
    const client = this.getClient();
    if (!client?.loggedIn) return;
    try {
      const track = await this.resolve(client, song);
      if (!track) {
        this.deps.report(song.id, { status: "not-found" });
        this.deps.log(
          `[spotify] #${song.id} not found: ${song.artists.join(", ")} - ${song.title}`
        );
        return;
      }
      let playlist = await this.tonight(client);
      const known = playlist.entries.find((e) => e.uri === track.uri);
      if (known) {
        // the same song asked for another way (a link and a library pick): one more vote
        if (!known.ids.includes(song.id)) {
          known.ids.push(song.id);
          known.votes += 1;
          known.key ??= song.key;
        }
        this.update({ playlist });
      } else {
        try {
          await client.addToPlaylist(playlist.id, track.uri);
        } catch (e) {
          // the DJ deleted tonight's playlist on Spotify: make it again
          if (!(e instanceof SpotifyError) || e.status !== 404) throw e;
          this.update({ playlist: undefined });
          playlist = await this.tonight(client);
          await client.addToPlaylist(playlist.id, track.uri);
        }
        const entry: PlaylistEntry = {
          uri: track.uri,
          ids: [song.id],
          key: song.key,
          votes: 1,
          at: this.now().getTime()
        };
        this.update({ playlist: { ...playlist, entries: [...playlist.entries, entry] } });
      }
      this.lastError = null;
      this.deps.report(song.id, {
        status: "added",
        uri: track.uri,
        name: `${track.artists.map((a) => a.name).join(", ")} – ${track.name}`,
        playlist: playlist.name
      });
      this.deps.log(`[spotify] #${song.id} added to "${playlist.name}": ${track.name}`);
      await this.applyOrder();
    } catch (e) {
      const msg = (e as Error).message;
      this.lastError = msg;
      if (e instanceof SpotifyError && !client.loggedIn) this.update({ token: undefined });
      this.deps.report(song.id, { status: "failed", error: msg });
      this.deps.log(`[spotify] #${song.id} failed: ${msg}`);
    }
  }

  /** The Spotify track of a request: a Spotify link's own, else the best search match. */
  private async resolve(
    client: SpotifyClient,
    song: ReadySong
  ): Promise<{ uri: string; name: string; artists: { name: string }[] } | null> {
    if (song.source === "spotify" && song.tag.startsWith("sp-")) {
      const id = song.tag.slice(3);
      try {
        return await client.getTrack(id);
      } catch {
        // the track lookup is optional: the link itself is enough to add it
        return {
          uri: `spotify:track:${id}`,
          name: song.title,
          artists: song.artists.map((name) => ({ name }))
        };
      }
    }
    const wanted: WantedSong =
      song.source === "youtube" || song.source === "soundcloud"
        ? { ...songFromVideo(song.title, song.artists[0] ?? null), durationSec: song.durationSec }
        : { title: song.title, artists: song.artists, durationSec: song.durationSec };
    const exact = bestMatch(await client.search(searchQuery(wanted)), wanted);
    if (exact) return exact;
    // field search is strict ("feat." in the title, a different artist spelling): try plain words
    const loose = `${wanted.artists[0] ?? ""} ${wanted.title}`.trim();
    return bestMatch(await client.search(loose), wanted);
  }

  /** Tonight's playlist, created on the first request of the night. */
  private async tonight(client: SpotifyClient): Promise<TonightPlaylist> {
    const current = this.current();
    if (current) return current;
    const name = playlistName(this.stored.party, this.now());
    const p = await client.createPlaylist(name, "Song requests from the party, added by LEDroom.");
    const playlist: TonightPlaylist = { id: p.id, name, url: p.url, entries: [] };
    this.update({ playlist });
    this.deps.log(`[spotify] new playlist "${name}"`);
    return playlist;
  }
}
