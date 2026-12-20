import { Logger, Module } from "@nestjs/common";
import { app } from "electron";
import path from "path";
import { LedModule } from "../led/led.module";
import { RekordboxDbModule } from "../rekordbox-db/rekordbox-db.module";
import { InMemorySetRepository, SetRepository, SqliteSetRepository } from "./set.repository";
import { SetBuilderService } from "./set-builder.service";
import { RekordboxSyncService } from "./rekordbox-sync.service";
import { NavidromeSyncService } from "./navidrome-sync.service";

const setRepositoryProvider = {
  provide: SetRepository,
  useFactory: (): SetRepository => {
    const logger = new Logger("SetRepository");
    let dbPath = "ledroom-sets.db";
    try {
      dbPath = path.join(app.getPath("userData"), "ledroom-sets.db");
    } catch {
      // not running under Electron: next to the working directory
    }
    const sqlite = SqliteSetRepository.tryOpen(dbPath);
    if (sqlite) return sqlite;
    logger.warn("better-sqlite3 unavailable — DJ sets are kept in memory only (NOT saved).");
    return new InMemorySetRepository();
  }
};

@Module({
  // LedModule: the app DB the Navidrome servers are kept in
  imports: [RekordboxDbModule, LedModule],
  providers: [SetBuilderService, setRepositoryProvider, RekordboxSyncService, NavidromeSyncService],
  exports: [SetBuilderService, SetRepository, RekordboxSyncService, NavidromeSyncService]
})
export class SetBuilderModule {}
