import { Module } from "@nestjs/common";
import { SongRequestService } from "./song-request.service";

@Module({
  providers: [SongRequestService],
  exports: [SongRequestService]
})
export class SongRequestModule {}
