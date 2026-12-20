import { Module } from "@nestjs/common";
import { SongMarksService } from "./song-marks.service";

@Module({
  exports: [SongMarksService],
  providers: [SongMarksService]
})
export class SongAnalysisModule {}
