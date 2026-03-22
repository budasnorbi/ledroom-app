import { Module } from "@nestjs/common";

import { RekordboxDbModule } from "../rekordbox-db/rekordbox-db.module";
import { TrpcControllerService } from "./trpc.controller";

@Module({
  exports: [TrpcControllerService],
  providers: [TrpcControllerService],
  imports: [RekordboxDbModule]
})
export class TrpcModule {}
