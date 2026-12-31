import { Module } from "@nestjs/common";
import { BackupModule } from "../backup/backup.module";
import { LedModule } from "../led/led.module";
import { RekordboxDbModule } from "../rekordbox-db/rekordbox-db.module";
import { SetBuilderModule } from "../set-builder/set-builder.module";
import { NasSyncService } from "./nas-sync.service";
import { RekordboxShareService } from "./rekordbox-share.service";

@Module({
  imports: [LedModule, BackupModule, RekordboxDbModule, SetBuilderModule],
  providers: [NasSyncService, RekordboxShareService],
  exports: [NasSyncService]
})
export class NasSyncModule {}
