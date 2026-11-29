import { Module } from "@nestjs/common";
import { ShowDirectorService } from "./show-director.service";

@Module({
  exports: [ShowDirectorService],
  providers: [ShowDirectorService]
})
export class ShowDirectorModule {}
