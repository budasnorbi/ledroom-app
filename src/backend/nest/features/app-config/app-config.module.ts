import { Module } from "@nestjs/common";
import { LedModule } from "../led/led.module";
import { RekordboxDbModule } from "../rekordbox-db/rekordbox-db.module";
import { SongRequestModule } from "../song-request/song-request.module";
import { AppConfigService } from "./app-config.service";

@Module({
  imports: [LedModule, RekordboxDbModule, SongRequestModule],
  providers: [AppConfigService],
  exports: [AppConfigService]
})
export class AppConfigModule {}
