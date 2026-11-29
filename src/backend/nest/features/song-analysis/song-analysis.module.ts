import { Module } from "@nestjs/common";
import { SongAnalysisService } from "./song-analysis.service";
import { SongAudioService } from "./song-audio.service";
import { SongMarksService } from "./song-marks.service";
import { SongStemsService } from "./song-stems.service";

@Module({
  exports: [SongAnalysisService, SongStemsService, SongMarksService, SongAudioService],
  providers: [SongAnalysisService, SongStemsService, SongMarksService, SongAudioService]
})
export class SongAnalysisModule {}
