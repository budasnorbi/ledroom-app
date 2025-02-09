import { Module } from "@nestjs/common";

import { TestService } from "../../features/test.service";
import { TrpcService } from "./trpc.service";
@Module({
  exports: [TrpcService],
  providers: [TestService, TrpcService]
})
export class TrpcModule {}
