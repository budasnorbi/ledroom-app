import { Injectable, Logger } from "@nestjs/common";
import type { PlaylistDto, PlaylistMatchResponseDto } from "../digest.schemas";
import {
  closeMatches,
  parseTracklist,
  parseTracklistId,
  toFeedItem,
  type PlaylistTrack
} from "../lib/playlist";
import { SettingsService } from "../settings/settings.service";
import { songSeedQuery } from "../lib/text";
import { BudgetExceededError } from "../soundcloud/budget.service";
import { ScError, SoundcloudService } from "../soundcloud/soundcloud.service";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

@Injectable()
export class PlaylistService {
  private readonly logger = new Logger(PlaylistService.name);

  constructor(
    private readonly sc: SoundcloudService,
    private readonly settings: SettingsService
  ) {}

  /** Fetch and parse a 1001tracklists page (no SoundCloud budget used). */
  async load(url: string): Promise<PlaylistDto> {
    const id = parseTracklistId(url);
    if (!id) throw new Error("Not a 1001tracklists tracklist URL");
    // The slug-less form can get a soft bot-block page; keep the original slug when present.
    const target = /^https?:\/\//i.test(url.trim())
      ? url.trim()
      : `https://www.1001tracklists.com/tracklist/${id}`;
    const res = await fetch(target, {
      headers: { "User-Agent": UA, Accept: "text/html" },
      signal: AbortSignal.timeout(20_000)
    });
    if (!res.ok) throw new Error(`1001tracklists returned ${res.status}`);
    const html = await res.text();
    const parsed = parseTracklist(html);
    if (parsed.tracks.length === 0) throw new Error("Could not find any tracks on that page");
    this.logger.log(`parsed tracklist ${id}: ${parsed.tracks.length} tracks`);
    return { id, title: parsed.title, tracks: parsed.tracks };
  }

  /**
   * Search SoundCloud for tracks[offset..offset+limit) and keep every close version above the play minimum.
   * Stops early (budgetExhausted) when the daily request budget is used up;
   * the caller resumes with nextOffset later.
   */
  async match(
    tracks: PlaylistTrack[],
    offset: number,
    limit: number
  ): Promise<PlaylistMatchResponseDto> {
    const matches: PlaylistMatchResponseDto["matches"] = [];
    let budgetExhausted = false;
    let error: string | null = null;
    const s = this.settings.config();
    const now = new Date();
    for (let i = offset; i < Math.min(offset + limit, tracks.length); i++) {
      const track = tracks[i];
      let results;
      try {
        results = await this.sc.searchTracks(songSeedQuery(track.artist, track.title));
      } catch (e) {
        if (e instanceof BudgetExceededError) {
          budgetExhausted = true;
          break;
        }
        if (e instanceof ScError) {
          // Transient (429/network/http): stop at this track so Continue retries it instead of
          // recording a false "no match" for a search that never ran.
          error = e.message;
          this.logger.warn(`search stopped at "${track.artist} - ${track.title}": ${e.message}`);
          break;
        }
        throw e;
      }
      matches.push({
        trackIndex: i,
        items: closeMatches(track, results, s.minPlays).map((m) => toFeedItem(m, s, now))
      });
    }
    const nextOffset = offset + matches.length;
    return { matches, nextOffset, done: nextOffset >= tracks.length, budgetExhausted, error };
  }
}
