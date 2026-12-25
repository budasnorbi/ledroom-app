import { Module } from "@nestjs/common";
import { RekordboxDbModule } from "../rekordbox-db/rekordbox-db.module";
import { WavToFlacService } from "./wav-to-flac.service";

@Module({
  imports: [RekordboxDbModule],
  providers: [WavToFlacService],
  exports: [WavToFlacService]
})
export class WavToFlacModule {}
