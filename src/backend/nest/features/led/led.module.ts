import { Logger, Module } from "@nestjs/common";
import { app } from "electron";
import path from "path";
import { RekordboxDbModule } from "../rekordbox-db/rekordbox-db.module";
import { DeckMixService } from "./deck-mix.service";
import { DeckReaderService } from "./deck-reader.service";
import { LayerSegments } from "./layer-segments";
import { LedService } from "./led.service";
import { ShowAutoGenService } from "./show-auto-gen.service";
import { InMemoryTimelineRepository, TimelineRepository } from "./timeline.repository";
import { SqliteTimelineRepository } from "./timeline.sqlite";
import { initPlugins } from "../plugins/plugins";
import { TransportService } from "./transport.service";
import { WledClient } from "./wled.client";
import { WledDiscovery } from "./wled.discovery";

/** Picks the SQLite store when the native module is available, else in-memory. */
const timelineProvider = {
  provide: TimelineRepository,
  useFactory: (): TimelineRepository => {
    const logger = new Logger("TimelineRepository");

    let dbPath = "ledroom-timeline.db";
    try {
      dbPath = path.join(app.getPath("userData"), "ledroom-timeline.db");
    } catch {
      // Electron app not ready / not running under Electron — fall back to cwd.
    }

    const sqlite = SqliteTimelineRepository.tryOpen(dbPath);
    if (sqlite) {
      logger.log(`SQLite timeline store at ${dbPath}`);
      initPlugins(sqlite);
      return sqlite;
    }

    logger.warn(
      "better-sqlite3 unavailable — using in-memory timeline store (edits are NOT persisted). " +
        "Run a Node-22 `pnpm install` + Electron rebuild to enable persistence."
    );
    const memory = new InMemoryTimelineRepository();
    initPlugins(memory);
    return memory;
  }
};

@Module({
  imports: [RekordboxDbModule],
  providers: [
    WledClient,
    WledDiscovery,
    TransportService,
    LayerSegments,
    LedService,
    DeckReaderService,
    DeckMixService,
    ShowAutoGenService,
    timelineProvider
  ],
  exports: [
    LedService,
    TransportService,
    WledClient,
    TimelineRepository,
    DeckReaderService,
    DeckMixService,
    ShowAutoGenService
  ]
})
export class LedModule {}
