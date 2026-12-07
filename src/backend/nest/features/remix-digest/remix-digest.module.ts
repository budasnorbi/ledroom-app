import { Logger, Module, OnModuleDestroy } from "@nestjs/common";
import path from "path";
import { CollectorService } from "./collector/collector.service";
import { DigestDb } from "./digest.db";
import { FeedbackService } from "./feed/feedback.service";
import { FollowingService } from "./following/following.service";
import { RankingService } from "./feed/ranking.service";
import { RemovedSongsService } from "./feed/removed-songs.service";
import { userDataDir } from "./paths";
import { PlaylistService } from "./playlist/playlist.service";
import { HistoricService } from "./seeds/historic.service";
import { LastfmService } from "./seeds/lastfm.service";
import { SeedsService } from "./seeds/seeds.service";
import { SongKeyService } from "./songkey/songkey.service";
import { SettingsService } from "./settings/settings.service";
import { BudgetService } from "./soundcloud/budget.service";
import { SoundcloudService } from "./soundcloud/soundcloud.service";

/** The services the tRPC procedures call. */
const API = [
  CollectorService,
  FeedbackService,
  FollowingService,
  HistoricService,
  PlaylistService,
  RankingService,
  RemovedSongsService,
  SeedsService,
  SettingsService,
  SongKeyService
];

/**
 * Remix Digest: on-demand search (Run now) for downloadable SoundCloud remixes of songs worth
 * playing, ranked in one feed. Its own database, `ledroom-digest.db` in the app data folder.
 */
@Module({
  providers: [
    {
      provide: DigestDb,
      useFactory: () => {
        try {
          return DigestDb.open(path.join(userDataDir(), "ledroom-digest.db"));
        } catch (e) {
          new Logger("RemixDigest").error(`Database not opened: ${(e as Error).message}`);
          return DigestDb.unavailable((e as Error).message);
        }
      }
    },
    ...API,
    BudgetService,
    SoundcloudService,
    LastfmService
  ],
  exports: API
})
export class RemixDigestModule implements OnModuleDestroy {
  constructor(private readonly db: DigestDb) {}

  onModuleDestroy(): void {
    this.db.close();
  }
}
