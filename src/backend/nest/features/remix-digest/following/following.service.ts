import { Injectable } from "@nestjs/common";
import type { FollowingResponseDto } from "../digest.schemas";
import { DAY_MS } from "../lib/candidate";
import { selectFollowing } from "../lib/following";
import { SettingsService } from "../settings/settings.service";
import { BudgetExceededError } from "../soundcloud/budget.service";
import { oauthToken, ScError, SoundcloudService } from "../soundcloud/soundcloud.service";

/**
 * How far back the stream is read, and the most stream pages (100 posts, 1 request each).
 * A busy stream of ~360 follows holds ~150 posts a day (checked 2026-12-07), so 7 days is ~11 pages.
 */
const DAYS = 7;
const MAX_STREAM_PAGES = 15;

/**
 * Following tab: remixes posted or reposted by the people the user follows on SoundCloud, minus
 * what the user already liked or reposted. Needs the user's login token (SC_OAUTH_TOKEN);
 * about 16 SoundCloud requests per load (more with many likes). Nothing is stored: liking a track on SoundCloud hides it
 * on the next load.
 */
@Injectable()
export class FollowingService {
  constructor(
    private readonly sc: SoundcloudService,
    private readonly settings: SettingsService
  ) {}

  async load(): Promise<FollowingResponseDto> {
    const empty = {
      groups: [],
      scanned: 0,
      hiddenOwn: 0,
      days: DAYS,
      oldestPost: null,
      warnings: []
    };
    if (!oauthToken()) return { enabled: false, budgetExhausted: false, ...empty };
    const warnings: string[] = [];
    const now = new Date();
    try {
      const meId = await this.sc.meId();
      const likedOrReposted = new Set<string>();
      for (const kind of ["likes", "reposts"] as const) {
        try {
          for (const id of await this.sc.myTrackIds(kind)) likedOrReposted.add(id);
        } catch (e) {
          // An unreadable list only means fewer tracks are hidden; the stream still shows.
          if (!(e instanceof ScError) || e.kind === "rate_limit") throw e;
          warnings.push(`Could not read your ${kind}: ${e.message}`);
        }
      }
      const posts = await this.sc.stream(new Date(now.getTime() - DAYS * DAY_MS), MAX_STREAM_PAGES);
      const { groups, hiddenOwn } = selectFollowing(
        posts,
        { meId, likedOrReposted },
        this.settings.config(),
        now
      );
      return {
        enabled: true,
        groups,
        scanned: posts.length,
        oldestPost: posts.length
          ? new Date(Math.min(...posts.map((p) => p.postedAt.getTime()))).toISOString()
          : null,
        hiddenOwn,
        days: DAYS,
        budgetExhausted: false,
        warnings
      };
    } catch (e) {
      if (e instanceof BudgetExceededError)
        return { enabled: true, budgetExhausted: true, ...empty, warnings: [e.message] };
      throw e;
    }
  }
}
