import { Module } from "@nestjs/common";

import { AppConfigModule } from "../app-config/app-config.module";
import { BackupModule } from "../backup/backup.module";
import { LedModule } from "../led/led.module";
import { NasSyncModule } from "../nas-sync/nas-sync.module";
import { RekordboxDbModule } from "../rekordbox-db/rekordbox-db.module";
import { SetBuilderModule } from "../set-builder/set-builder.module";
import { SongRequestModule } from "../song-request/song-request.module";
import { WavToFlacModule } from "../wav-to-flac/wav-to-flac.module";
import { TrpcControllerService } from "./trpc.controller";

@Module({
  exports: [TrpcControllerService],
  providers: [TrpcControllerService],
  imports: [
    RekordboxDbModule,
    LedModule,
    SetBuilderModule,
    SongRequestModule,
    AppConfigModule,
    BackupModule,
    NasSyncModule,
    WavToFlacModule
  ]
})
export class TrpcModule {}
