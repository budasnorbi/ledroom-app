import { Module } from "@nestjs/common";

import { LedModule } from "../led/led.module";
import { RekordboxDbModule } from "../rekordbox-db/rekordbox-db.module";
import { SetBuilderModule } from "../set-builder/set-builder.module";
import { ShowDirectorModule } from "../show-director/show-director.module";
import { SongAnalysisModule } from "../song-analysis/song-analysis.module";
import { SongRequestModule } from "../song-request/song-request.module";
import { RemixDigestModule } from "../remix-digest/remix-digest.module";
import { TrpcControllerService } from "./trpc.controller";

@Module({
  exports: [TrpcControllerService],
  providers: [TrpcControllerService],
  imports: [
    RekordboxDbModule,
    LedModule,
    SongAnalysisModule,
    ShowDirectorModule,
    SetBuilderModule,
    SongRequestModule,
    RemixDigestModule
  ]
})
export class TrpcModule {}
