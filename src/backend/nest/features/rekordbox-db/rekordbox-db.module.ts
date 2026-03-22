import { Module } from "@nestjs/common";
import { RekordboxRepository } from "./rekordbox-db.repository";
import { RekordboxDBService } from "./rekordbox-db.service";

@Module({
  exports: [RekordboxDBService],
  providers: [RekordboxDBService, RekordboxRepository]
})
export class RekordboxDbModule {}
