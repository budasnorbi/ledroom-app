import { Module } from "@nestjs/common";

import { TestService } from "./features/test.service";

import { TrpcModule } from "./shared/trpc/trpc.module";

@Module({
  imports: [TrpcModule],
  controllers: [],
  providers: [TestService]
})
export class AppModule {}
