import { Module } from "@nestjs/common";
import { TrpcModule } from "./features/trpc/trpc.module";

@Module({
  imports: [TrpcModule],
  controllers: [],
  providers: []
})
export class AppModule {}
