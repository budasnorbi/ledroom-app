import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { TrpcService } from "./shared/trpc/trpc.service";

export async function bootstrapNest() {
  const app = await NestFactory.create(AppModule);
  const trpc = app.get(TrpcService);

  return { trpc };
}
