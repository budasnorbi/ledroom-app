import { Module } from "@nestjs/common";
import { LedModule } from "./features/led/led.module";
import { TrpcModule } from "./features/trpc/trpc.module";

@Module({
  imports: [TrpcModule, LedModule],
  controllers: [],
  providers: []
})
export class AppModule {}
