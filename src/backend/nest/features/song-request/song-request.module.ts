import { Module } from "@nestjs/common";
import { LedModule } from "../led/led.module";
import { SetBuilderModule } from "../set-builder/set-builder.module";
import { SongRequestService } from "./song-request.service";

@Module({
  // the library guests browse (set builder) and the key playing now (rekordbox decks)
  imports: [SetBuilderModule, LedModule],
  providers: [SongRequestService],
  exports: [SongRequestService]
})
export class SongRequestModule {}
